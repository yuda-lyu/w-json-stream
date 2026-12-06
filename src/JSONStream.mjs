//fork from: https://github.com/dominictarr/JSONStream/blob/master/index.js
import Parser from 'jsonparse'
import { Buffer } from 'buffer'
import through from './through.mjs' //統一使用stream, 並改寫為es6, 避免重複減少打包體積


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

// exports.parse = function (path, map) {
/**
 * 建立JSON解析stream, 修改自JSONStream, 相對原版之修改(皆為對無效輸入由放行改為報錯, 或供parseByStream取單一根值):
 * (1)輸入結束時若JSON尚未完整(字串/陣列/物件未閉合, 字面值或數字不完整)則發error, 原版只發data與end而無error;
 * (2)嚴格化jsonparse放行之無效JSON: 尾隨逗號(如[1,]、{"a":1,})、值缺漏(如{"a":})、不合JSON文法之數字(如1.、-.5);
 * (3)字串片段(stream.write(string))各自轉為UTF-8位元組, 結尾之高代理暫存至下一片段併入, 不切開代理對(Buffer片段由jsonparse處理跨片段之多位元組字元);
 * (4)第3參數onRoot: 每完成一個根值(含0、false、空字串、null等假值)即以該值呼叫, 供取得整個根值而不依賴path(path為null時data只會送出真值之根)
 *
 * @param {String|Array|null} [path] 過濾路徑, 同JSONStream
 * @param {Function} [map] 映射函數, 同JSONStream
 * @param {Function} [onRoot] 每完成一個根值之回呼函數, 回呼參數為該根值
 * @returns {Stream} 回傳through風格之stream
 */
function parse(path, map, onRoot) {
    let header
    let footer
    let failed = false //是否已發出error, 之後不再發第二個, 亦不做結尾檢查
    let flushing = false //是否正於結尾補空白以結算頂層數字

    function check(x, y) {
        if (typeof x === 'string') {
            return y === x
        }
        else if (x && typeof x.exec === 'function') {
            return x.exec(y)
        }
        else if (typeof x === 'boolean' || typeof x === 'object') {
            return x
        }
        else if (typeof x === 'function') {
            return x(y)
        }
        return false
    }

    //parser
    let parser = new Parser()

    //carry, 字串片段結尾之高代理(其低代理在下一片段): 各片段獨立轉為UTF-8位元組時被切開之代理對會成為U+FFFD, 故暫存至下一片段併入
    let carry = ''

    //stream
    let stream = through(
        function (chunk) {
            if (carry !== '') {
                if (typeof chunk === 'string') {
                    chunk = carry + chunk
                }
                else {
                    parser.write(Buffer.from(carry)) //Buffer片段無法與暫存之高代理成對, 先單獨寫出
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
            parser.write(chunk)
        },
        function (data) {
            if (data) {
                stream.write(data)
            }

            //結尾仍暫存之高代理(其後無低代理)單獨寫出
            if (carry !== '') {
                parser.write(Buffer.from(carry))
                carry = ''
            }

            //結尾檢查: 輸入已結束但JSON尚未完整(如截斷之'[1,2,'), jsonparse不會報錯, 故於此補發error
            if (!failed) {
                //補一個空白: 頂層數字須遇到非數字字元才會結算(如'123', 不完整之數字如'-'亦於此報錯); 其餘狀態無影響(完整時略過, 字串內只附加, 未完成之字面值報錯而於onError改報提前結束)
                flushing = true
                parser.write(Buffer.from(' '))
                flushing = false
                if (!failed && (parser.tState !== C.START || parser.stack.length > 0)) {
                    failed = true
                    stream.emit('error', new Error('Invalid JSON (Unexpected end of JSON input)'))
                }
            }

            if (header) {
                stream.emit('header', header)
            }
            if (footer) {
                stream.emit('footer', footer)
            }
            stream.queue(null)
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

            if (key && !key.recurse) {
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
                if (!nextKey) return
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
        if (data != null) {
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
            this.tState = C.STOP
            return this.onError(new Error('Invalid JSON (Unexpected number)'))
        }

        parser._onToken(token, value)
        if (this.stack.length === 0 && !failed) {
            if (onRoot) {
                //根值完成, stream.root為該根值(含假值), onRoot不依賴stream.queue(null代表結束故無法送出)
                onRoot(stream.root)
            }
            if (stream.root) {
                if (!path) {
                    stream.queue(stream.root)
                }
                // count = 0
                stream.root = null
            }
        }
    }

    parser.onError = function (err) {
        failed = true
        if (flushing && err.message.includes('at position')) {
            //結尾補空白結算數字時之字元錯誤(如僅有'-'), 錯誤實為輸入提前結束, 不顯示補入之空白
            err = new Error('Invalid JSON (Unexpected end of JSON input)')
        }
        else if (err.message.includes('at position')) {
            err.message = 'Invalid JSON (' + err.message + ')'
        }
        stream.emit('error', err)
    }

    function setHeaderFooter(key, value) {
        // header has not been emitted yet
        if (header !== false) {
            header = header || {}
            header[key] = value
        }

        // footer has not been emitted yet but header has
        if (footer !== false && header === false) {
            footer = footer || {}
            footer[key] = value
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
