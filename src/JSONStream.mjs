//fork from: https://github.com/dominictarr/JSONStream/blob/master/index.js
import Parser from 'jsonparse'
import { Buffer } from 'buffer'
import setOwnKey from 'wsemi/src/setOwnKey.mjs'
import isu8arr from 'wsemi/src/isu8arr.mjs'
import isThenable from 'wsemi/src/isThenable.mjs'
import through from './through.mjs' //統一使用stream, 並改寫為es6, 避免重複減少打包體積
import pm2resolve from 'wsemi/src/pm2resolve.mjs'


// let bufferFrom = Buffer.from && Buffer.from !== Uint8Array.from

/*
  the value of this.stack that creationix's jsonparse has is weird.
  it makes this code ugly, but his problem is way harder that mine,
  so i'll forgive him.
*/

//jsonparse之常數(Parser.C), 供嚴格化檢查與結尾檢查使用
let C = Parser.C

//JSON規定之數字文法, jsonparse對'1.'、'-.5'、'1.e5'、'-01'等亦會放行, 於NUMBER token時以此攔下
let rxJsonNumber = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$/

//findTokenEnd, 重新走訪片段buf至第nth個token結束, 回傳該token最後一個位元組於片段內之位置; 只於報錯時呼叫(jsonparse之結構錯誤不帶位置)
//st為開始處理該片段前之詞法狀態, nSkip為該片段開頭仍屬前一片段末字元之位元組數; 逐位元組餵入
function findTokenEnd(buf, nth, st, nSkip) {
    let p = new Parser()
    let n = 0
    p.onToken = function () {
        n++
    }
    p.onError = function () {} //預設會拋錯: 數字遇無效字元而結束時, 該字元隨即報錯, 而此處只取token之位置
    Object.assign(p, st)
    for (let i = nSkip; i < buf.length; i++) {
        let bNumber = p.tState === C.NUMBER1 || p.tState === C.NUMBER3
        //字串內之多位元組字元: 同jsonparse依首位元組取其長度而整個略過, 其後各位元組不論為何皆不影響token之分界
        if (p.tState === C.STRING1 && buf[i] >= 0x80) i += buf[i] >= 0xf0 ? 3 : (buf[i] >= 0xe0 ? 2 : 1)
        else p.write(buf.subarray(i, i + 1))
        if (n >= nth) {
            return bNumber ? i - 1 : i //數字遇其後一個字元才結束
        }
    }
    return buf.length - 1
}

// exports.parse = function (path, map) {
/**
 * 建立JSON解析stream, 修改自JSONStream, 相對原版之修改(皆為對無效輸入由放行改為報錯, 或供parseByStream取單一根值):
 * (1)輸入結束時若JSON尚未完整(字串/陣列/物件未閉合, 字面值或數字不完整)則發error, 原版只發data與end而無error;
 * (2)嚴格化jsonparse放行之無效JSON: 尾隨逗號(如[1,]、{"a":1,})、值缺漏(如{"a":})、不合JSON文法之數字(如1.、-.5);
 * (3)字串片段(stream.write(string))各自轉為UTF-8位元組, 結尾之高代理暫存至下一片段併入, 不切開代理對; 位元組片段可於任意位元組切開; 字串與位元組以外之片段發error;
 * (4)第3參數onRoot: 每完成一個根值(含0、false、空字串、null等假值)即以該值呼叫, 供取得整個根值而不依賴data(null無法以data送出);
 * (5)物件成員一律為自有屬性: 各種寫法之鍵與JSON.parse之結果相同;
 * (6)第4參數withKey: 送出{ key, value }, 使null亦能送出(物件模式串流以null代表結束, 不能直接送出null), 此時不套用map;
 * (7)路徑陣列內之空字串代表空字串鍵; 路徑為空陣列者送出根值, 含0、false、空字串;
 * (8)錯誤訊息只含位置(整份輸入之UTF-8位元組位置, 自0起算; 字元錯誤為該字元, 其餘為該token之最後一個位元組), 不含輸入之字元
 *
 * @param {String|Array|null} [path] 過濾路徑, 同JSONStream
 * @param {Function} [map] 映射函數, 同JSONStream
 * @param {Function} [onRoot] 每完成一個根值之回呼函數, 回呼參數為該根值
 * @param {Boolean} [withKey=false] 是否以{ key, value }送出
 * @returns {Stream} 回傳through風格之stream
 */
function parse(path, map, onRoot, withKey) {
    let header
    let footer
    let failure = null //已發出之error, 之後不再發第二個, 亦不做結尾檢查
    let flushing = false //是否正於結尾補空白以結算頂層數字

    function check(x, y) {
        if (typeof x === 'string') {
            return y === x
        }
        else if (x && typeof x.exec === 'function') {
            if (!x.global && !x.sticky) {
                return x.exec(y)
            }
            //帶g或y之正則自其lastIndex起比對並改寫之: 一律自0起, 並還原使用端之值
            let n = x.lastIndex
            x.lastIndex = 0
            try {
                return x.exec(y)
            }
            finally {
                x.lastIndex = n
            }
        }
        else if (typeof x === 'boolean' || typeof x === 'object') {
            return x
        }
        else if (typeof x === 'function') {
            let r = x(y)
            if (isThenable(r)) { //Promise恆為真值, 視為結果則全部選中
                pm2resolve(() => r)() //不等待, 只使其拒絕不成為未處理之拒絕
                stop(new Error('invalid filter: a function must not return a Promise'))
                return false
            }
            return r
        }
        return false
    }

    //parser
    let parser = new Parser()

    //feed, 將片段交給parser, 並記錄報錯時計算位置所需者: 該片段之前之位元組數, 開始處理該片段前之詞法狀態, 該片段內已完成之token數
    //多位元組字元被切在片段之間時, jsonparse只能接合兩段(其後之片段須一次給足該字元所餘之位元組), 不足者複製於held, 併入下一片段
    let feeding = null
    let held = null
    let nByte = 0
    let nToken = 0
    function feed(buf) {
        if (held) {
            buf = Buffer.concat([held, buf])
            held = null
        }
        if (buf.length < parser.bytes_remaining) {
            held = Buffer.from(buf)
            return
        }
        feeding = { buf, nSkip: parser.bytes_remaining, st: { tState: parser.tState, string: parser.string } }
        nToken = 0
        parser.write(buf)
        nByte += buf.length
    }

    //stop, 發出error(只發一次, 銷毀後不發), 並停止處理其後之輸入
    function stop(err) {
        if (failure || stream.destroyed) return
        failure = err
        parser.tState = C.STOP
        stream.emit('error', err)
    }

    //fail, 輸入無效
    function fail(msg) {
        stop(new Error('Invalid JSON (' + msg + ')'))
    }

    //carry, 字串片段結尾之高代理(其低代理在下一片段): 各片段獨立轉為UTF-8位元組時被切開之代理對會成為U+FFFD, 故暫存至下一片段併入
    let carry = ''

    //stream, 兩函數皆回傳已發出之error(無則null), 供write與end之回呼
    let stream = through(
        function (chunk) {
            if (typeof chunk !== 'string') {
                if (!isu8arr(chunk)) {
                    fail('Unexpected chunk: must be a string or Uint8Array')
                    return failure
                }
                chunk = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength) //同一記憶體區段
            }
            if (carry !== '') {
                if (typeof chunk === 'string') {
                    chunk = carry + chunk
                }
                else {
                    feed(Buffer.from(carry)) //Buffer片段無法與暫存之高代理成對, 先單獨寫出
                }
                carry = ''
            }
            if (typeof chunk === 'string') {
                // console.log(`typeof chunk === 'string'`)
                //chunk = bufferFrom ? Buffer.from(chunk) : new Buffer(chunk)
                let n = chunk.length
                let c = chunk.charCodeAt(n - 1) //空字串為NaN, 下列比較不成立
                if ((c & 0xFC00) === 0xD800) { //高代理(0xD800至0xDBFF)
                    carry = chunk.slice(n - 1)
                    chunk = chunk.slice(0, n - 1)
                }
                chunk = Buffer.from(chunk)
            }
            feed(chunk)
            return failure
        },
        function (data) {
            if (data) {
                stream.write(data)
            }

            //結尾仍暫存之高代理(其後無低代理)單獨寫出
            if (carry !== '') {
                feed(Buffer.from(carry))
                carry = ''
            }

            //結尾檢查: 輸入已結束但JSON尚未完整(如截斷之'[1,2,'), jsonparse不會報錯, 故於此補發error
            if (!failure) {
                //補一個空白: 頂層數字須遇到非數字字元才會結算(如'123', 不完整之數字如'-'亦於此報錯); 其餘狀態無影響(完整時略過, 字串內只附加, 未完成之字面值報錯而於onError改報提前結束)
                flushing = true
                feed(Buffer.from(' '))
                flushing = false
                if (parser.tState !== C.START || parser.stack.length > 0) {
                    fail('Unexpected end of JSON input')
                }
            }
            if (stream.destroyed) { //於error之處理函數內銷毀
                return failure
            }

            if (header) {
                stream.emit('header', header)
            }
            if (footer) {
                stream.emit('footer', footer)
            }
            stream.queue(null)
            return failure
        }
    )

    if (typeof path === 'string') {
        path = path.split('.').map(function (e) {
            if (e === '$*') {
                return { emitKey: true }
            }
            else if (e === '*') {
                return true
            }
            else if (e === '') { // '..'.split('.') returns an empty string
                return { recurse: true }
            }
            else {
                return e
            }
        })
    }

    // let count = 0
    // let _key
    if (!path || !path.length) {
        path = null
    }

    parser.onValue = function (value) {
        if (!this.root) {
            stream.root = value
        }

        if (!path) return

        let i = 0 // iterates on path
        let j = 0 // iterates on stack
        let emitKey = false
        let emitPath = false
        while (i < path.length) {
            let key = path[i]
            let c
            j++

            if (key === '' || (key && !key.recurse)) {
                c = (j === this.stack.length) ? this : this.stack[j]
                if (!c) return
                if (!check(key, c.key)) {
                    setHeaderFooter(c.key, value)
                    return
                }
                emitKey = !!key.emitKey
                emitPath = !!key.emitPath
                i++
            }
            else {
                i++
                let nextKey = path[i]
                if (!nextKey && nextKey !== '') return
                while (true) {
                    c = (j === this.stack.length) ? this : this.stack[j]
                    if (!c) return
                    if (check(nextKey, c.key)) {
                        i++
                        if (!Object.isFrozen(this.stack[j])) {
                            this.stack[j].value = null
                        }
                        break
                    }
                    else {
                        setHeaderFooter(c.key, value)
                    }
                    j++
                }
            }

        }

        // emit header
        if (header) {
            stream.emit('header', header)
            header = false
        }
        if (j !== this.stack.length) return

        // count++
        let actualPath = this.stack.slice(1).map(function(element) {
            return element.key
        }).concat([this.key])
        let data = value
        if (withKey) {
            data = { key: this.key, value }
            if (emitPath) {
                data['path'] = actualPath
            }
            stream.queue(data)
        }
        else if (data != null) {
            if ((data = map ? map(data, actualPath) : data) != null) {
                if (emitKey || emitPath) {
                    data = { value: data }
                    if (emitKey) {
                        data['key'] = this.key
                    }
                    if (emitPath) {
                        data['path'] = actualPath
                    }
                }

                stream.queue(data)
            }
        }
        if (this.value) delete this.value[this.key]
        for (let k in this.stack) {
            if (!Object.isFrozen(this.stack[k])) {
                this.stack[k].value = null
            }
        }
    }
    parser._onToken = parser.onToken

    parser.onToken = function (token, value) {
        nToken++

        //jsonparse以賦值寫入物件成員, 鍵名為__proto__時先建立同名自有屬性, 其後之賦值即寫入該自有屬性而不改設原型
        if (this.state === C.VALUE && this.mode === C.OBJECT && this.key === '__proto__' && this.value) {
            setOwnKey(this.value, this.key, undefined)
        }

        //嚴格化, 以下為jsonparse放行但JSON不允許者, 交由parseError報錯(同時將tState設為STOP, 之後之輸入不再處理)
        if (token === C.RIGHT_BRACE && ((this.state === C.VALUE && this.mode === C.OBJECT) || (this.state === C.KEY && this.key !== undefined))) {
            //{"a":}與{"a":1,}
            return this.parseError(token, value)
        }
        if (token === C.RIGHT_BRACKET && this.state === C.VALUE && this.mode === C.ARRAY && this.key !== 0) {
            //[1,]
            return this.parseError(token, value)
        }
        if (token === C.NUMBER && !rxJsonNumber.test(this.string)) {
            //1.、-.5、1.e5、-01
            return fail('Unexpected number at position ' + tokenPosition())
        }

        parser._onToken(token, value)
        if (this.stack.length === 0 && !failure) {
            if (onRoot) {
                //根值完成, stream.root為該根值(含假值), onRoot不依賴stream.queue(null代表結束故無法送出)
                onRoot(stream.root)
            }
            if (!path) {
                if (withKey) {
                    stream.queue({ key: undefined, value: stream.root })
                }
                else if (stream.root !== null) {
                    stream.queue(stream.root)
                }
            }
            // count = 0
            stream.root = null
        }
        if (stream.destroyed) { //於data等處理函數內銷毀: 同一片段之其餘內容不再處理
            this.tState = C.STOP
        }
    }

    //tokenPosition, 目前token最後一個位元組於整份輸入之位置
    function tokenPosition() {
        return nByte + findTokenEnd(feeding.buf, nToken, feeding.st, feeding.nSkip)
    }

    //jsonparse之三種錯誤(其訊息帶輸入之字元或值, 位置為片段內之位置), 改為固定詞彙加整份輸入之位置
    parser.charError = function (buffer, i) {
        //結尾補空白結算數字時之字元錯誤(如僅有'-'), 錯誤實為輸入提前結束, 不顯示補入之空白
        fail(flushing ? 'Unexpected end of JSON input' : 'Unexpected character at position ' + (nByte + i))
    }
    parser.parseError = function () {
        fail('Unexpected token at position ' + tokenPosition())
    }
    parser.onError = function (err) { //僅餘無效之UTF-8位元組由此報錯
        let i = parseInt(err.message.split('at position ')[1], 10)
        fail('Invalid UTF-8 character at position ' + (nByte + i))
    }

    function setHeaderFooter(key, value) {
        // header has not been emitted yet
        if (header !== false) {
            header = header || {}
            setOwnKey(header, String(key), value)
        }

        // footer has not been emitted yet but header has
        if (footer !== false && header === false) {
            footer = footer || {}
            setOwnKey(footer, String(key), value)
        }
    }

    return stream
}

// exports.stringify = function (op, sep, cl, indent) {
//     indent = indent || 0
//     if (op === false) {
//         op = ''
//         sep = '\n'
//         cl = ''
//     }
//     else if (op == null) {

//         op = '[\n'
//         sep = '\n,\n'
//         cl = '\n]\n'

//     }

//     //else, what ever you like

//     let stream
//     let first = true
//     let anyData = false
//     stream = through(function (data) {
//         anyData = true
//         try {
//             let json = JSON.stringify(data, null, indent)
//         }
//         catch (err) {
//             return stream.emit('error', err)
//         }
//         if (first) {
//             first = false; stream.queue(op + json)
//         }
//         else stream.queue(sep + json)
//     },
//     function (data) {
//         if (!anyData) {
//             stream.queue(op)
//         }
//         stream.queue(cl)
//         stream.queue(null)
//     })

//     return stream
// }

// exports.stringifyObject = function (op, sep, cl, indent) {
//     indent = indent || 0
//     if (op === false) {
//         op = ''
//         sep = '\n'
//         cl = ''
//     }
//     else if (op == null) {

//         op = '{\n'
//         sep = '\n,\n'
//         cl = '\n}\n'

//     }

//     //else, what ever you like

//     let first = true
//     let anyData = false
//     let stream = through(function (data) {
//         anyData = true
//         let json = JSON.stringify(data[0]) + ':' + JSON.stringify(data[1], null, indent)
//         if (first) {
//             first = false; this.queue(op + json)
//         }
//         else this.queue(sep + json)
//     },
//     function (data) {
//         if (!anyData) this.queue(op)
//         this.queue(cl)

//         this.queue(null)
//     })

//     return stream
// }

let JSONStream = {
    parse,
}

export default JSONStream
