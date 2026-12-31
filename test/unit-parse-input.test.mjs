/* eslint-disable no-new-wrappers */
import assert from 'assert/strict'
import vm from 'vm'
import json from '../src/WJsonStream.mjs'
import JSONStream from '../src/JSONStream.mjs'
import through from '../src/through.mjs'
import { mkRng, ri, pick } from './tools/fuzzJson.mjs'
import { viaCreateParseStream } from './tools/parity.mjs'


let bs = String.fromCharCode(92)

//把鍵名之每個字元隨機寫成原樣或跳脫(十六進位之大小寫亦隨機)
function writeKey(r, key) {
    let s = ''
    for (let i = 0; i < key.length; i++) {
        if (r() < 0.5) {
            s += key[i]
            continue
        }
        let hex = key.charCodeAt(i).toString(16).padStart(4, '0')
        s += bs + 'u' + hex.split('').map((c) => (r() < 0.5 ? c.toUpperCase() : c)).join('')
    }
    return '"' + s + '"'
}

//產生隨機物件文字(鍵名取自易混淆之內建名稱, 含重複鍵)
function genText(r, depth) {
    let k = r()
    if (depth <= 0 || k < 0.3) return pick(r, ['1', '"s"', 'null', 'true', '{}', '[]'])
    if (k < 0.4) return '[' + Array.from({ length: ri(r, 3) }, () => genText(r, depth - 1)).join(',') + ']'
    let n = ri(r, 5)
    return '{' + Array.from({ length: n }, () => writeKey(r, pick(r, ['__proto__', '__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty', 'a', 'b'])) + ':' + genText(r, depth - 1)).join(',') + '}'
}

//逐層比對: 自有鍵清單(含次序)、原型、值; 不同時回傳路徑
function diffOwn(a, b, path = '$') {
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return Object.is(a, b) ? '' : path
    if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return path + ' prototype'
    let ka = Reflect.ownKeys(a)
    let kb = Reflect.ownKeys(b)
    if (ka.join('|') !== kb.join('|')) return `${path} keys ${ka} vs ${kb}`
    for (let k of ka) {
        let da = Object.getOwnPropertyDescriptor(a, k)
        let db = Object.getOwnPropertyDescriptor(b, k)
        if (da.enumerable !== db.enumerable || da.writable !== db.writable || da.configurable !== db.configurable) return `${path}.${k} descriptor`
        let d = diffOwn(da.value, db.value, `${path}.${k}`)
        if (d) return d
    }
    return ''
}

let datas = (evs) => evs.filter((e) => e.type === 'data').map((e) => e.value)

//依序記錄串流之事件
function record(s) {
    let evs = []
    s.on('data', (d) => evs.push('data:' + (typeof d === 'object' ? JSON.stringify(d) : d)))
    s.on('error', (e) => evs.push('error:' + e.message))
    s.on('end', () => evs.push('end'))
    s.on('close', () => evs.push('close'))
    return evs
}


//規則帳本R9: 解析端之鍵、過濾、選項與輸入檢查
describe('unit-parse-input', function() {

    //R9-1: 鍵名不論以原樣或跳脫書寫, 結果與JSON.parse相同(自有鍵清單、次序、原型、屬性描述)
    it('should build the same own keys and prototypes as JSON.parse however keys are written', async function() {
        let r = mkRng(1808)
        let nProto = 0
        for (let i = 0; i < 3000; i++) {
            let text = genText(r, 4)
            let ref = JSON.parse(text)
            assert.equal(diffOwn(await json.parseByStream(text), ref), '', text)
            if (JSON.stringify(ref).includes('__proto__')) nProto++
            //createParseStream: 每個子值與其鍵名(null不送出)
            let kvs = ref === null || typeof ref !== 'object' ? [] : Object.keys(ref)
            if (new Set(kvs).size !== kvs.length || /^"/.test(text)) continue
            let got = datas(await viaCreateParseStream(json, [text], '$*'))
            let last = new Map(got.map((d) => [String(d.key), d.value])) //重複鍵取後者, 同JSON.parse
            for (let k of kvs) {
                if (ref[k] === null || !last.has(k)) continue
                let want = Object.getOwnPropertyDescriptor(ref, k).value
                if (want !== null && got.filter((d) => String(d.key) === k).length === 1) assert.equal(diffOwn(last.get(k), want), '', text)
            }
        }
        assert.ok(nProto > 1000, `nProto=${nProto}`)
        assert.equal(Object.prototype.polluted, undefined)
    })

    //R9-2: 這些鍵不必改交JSON.parse而仍以串流解析(大整數字面值維持字串可證其走串流)
    it('should keep streaming when a key needs own-property handling', async function() {
        let v = await json.parseByStream('{"__proto__":{"id":12345678901234567890},"a":1}')
        assert.deepEqual(Object.keys(v), ['__proto__', 'a'])
        assert.equal(Object.getOwnPropertyDescriptor(v, '__proto__').value.id, '12345678901234567890')
    })

    //R9-3: header與footer事件之物件亦以自有屬性寫入
    it('should write header and footer members as own properties', async function() {
        let s = JSONStream.parse('list.*')
        let got = {}
        s.on('header', (h) => {
            got.header = h
        })
        s.on('footer', (f) => {
            got.footer = f
        })
        s.on('data', () => {})
        s.end('{"__proto__":{"x":1},"n":1,"list":[1],"__proto__":{"y":2},"m":2}')
        assert.ok(Object.keys(got.header).includes('n') && Object.keys(got.footer).includes('m'))
        for (let o of [got.header, got.footer]) {
            assert.ok(Object.getPrototypeOf(o) === Object.prototype)
            assert.ok(Object.prototype.hasOwnProperty.call(o, '__proto__'))
        }
    })

    //R9-4: 預設不送出null(物件模式串流以null代表結束); 給opt.withKey為true時每個值以{ key, value }送出, 含null; 根值之key為undefined
    it('should send { key, value } including null when opt.withKey is true', async function() {
        let w = { withKey: true }
        let run = async (text, filter, opt) => {
            let evs = await viaCreateParseStream(json, [text], filter, opt)
            assert.deepEqual(evs.filter((e) => e.type !== 'data').map((e) => e.type), ['end'], text)
            return datas(evs)
        }
        assert.deepEqual(await run('[1,null,2]'), [{ value: 1, key: 0 }, { value: 2, key: 2 }]) //預設: null不送出
        assert.deepEqual(await run('{"a":null}', 'a'), [])
        assert.deepEqual(await run('[1,null,2]', undefined, w), [{ key: 0, value: 1 }, { key: 1, value: null }, { key: 2, value: 2 }])
        assert.deepEqual(await run('{"a":null}', undefined, w), [{ key: 'a', value: null }])
        assert.deepEqual(await run('{"a":null,"b":{"a":null}}', 'a', w), [{ key: 'a', value: null }])
        assert.deepEqual(await run('{"a":[null,{"c":null},0,"",false]}', 'a.*', w), [{ key: 0, value: null }, { key: 1, value: { c: null } }, { key: 2, value: 0 }, { key: 3, value: '' }, { key: 4, value: false }])
        for (let [text, value] of [['null', null], ['0', 0], ['""', ''], ['false', false], ['[null]', [null]], ['{}', {}]]) {
            assert.deepEqual(await run(text, [], w), [{ key: undefined, value }], text)
        }
        assert.deepEqual(await run('null 1', [], w), [{ key: undefined, value: null }, { key: undefined, value: 1 }]) //多個根值各送一次
        assert.deepEqual(await run('null', undefined, w), []) //預設過濾為第一層之子值, 根值不在其內
        assert.deepEqual(await run('{"a":{"b":null}}', ['a', { emitPath: true }], w), [{ key: 'b', value: null, path: ['a', 'b'] }])
    })

    //R9-5: opt.withKey須恰為true; 未給、無效、讀取拋錯、非一般物件皆同未給; opt.debug為true時提示而不含輸入值
    it('should ignore an invalid opt when createParseStream', async function() {
        class Opt {
            constructor() {
                this.withKey = true
            }
        }
        let opts = [undefined, null, {}, 1, 'withKey', [], new Opt(), Object.create({ withKey: true }), { withKey: 'true' }, { withKey: 1 }, { withKey: null }, { withKey: false }, {
            get withKey() {
                throw new Error('no')
            }
        }]
        for (let opt of opts) {
            assert.deepEqual(datas(await viaCreateParseStream(json, ['[null,1]'], undefined, opt)), [{ value: 1, key: 1 }])
        }
        let n = 0
        await viaCreateParseStream(json, ['[null]'], undefined, {
            get withKey() {
                n++
                return true
            }
        })
        assert.equal(n, 1)
        let msgs = []
        let funLog = (m) => msgs.push(m)
        await viaCreateParseStream(json, ['[1]'], undefined, { withKey: 'secret-value', withkey: true, debug: true, funLog })
        assert.deepEqual(msgs, [
            '[w-json-stream createParseStream] invalid opt.withkey: unknown option, ignored',
            '[w-json-stream createParseStream] invalid opt.withKey: must be a boolean, using default false',
        ])
    })

    //R9-6: filter: 未給取'$*'; []為根值; ['']與含''之陣列為空字串鍵; 陣列以Array.isArray判定
    it('should honor every kind of filter when createParseStream', async function() {
        let text = '{"a":1,"":{"":5,"c":6},"d":{"":7}}'
        let kvs = [{ value: 1, key: 'a' }, { value: { '': 5, 'c': 6 }, key: '' }, { value: { '': 7 }, key: 'd' }]
        let tagged = ['a']
        tagged[Symbol.toStringTag] = 'X'
        let table = [
            [undefined, kvs],
            [null, kvs],
            ['$*', kvs],
            [[], [{ 'a': 1, '': { '': 5, 'c': 6 }, 'd': { '': 7 } }]],
            [[''], [{ '': 5, 'c': 6 }]],
            [['', ''], [5]],
            [['d', ''], [7]],
            [['', 'c'], [6]],
            [[true, ''], [5, 7]],
            [[/^d$/, true], [7]],
            [[(k) => k === 'a'], [1]],
            ['a', [1]],
            [tagged, [1]],
        ]
        for (let [filter, want] of table) {
            assert.deepEqual(datas(await viaCreateParseStream(json, [text], filter)), want, String(filter && JSON.stringify(filter)))
        }
        //遞迴與空字串鍵並用: 與[同結構而該鍵名為一般字串]之結果相同
        let deep = '{"a":1,"K":{"K":5,"c":6},"d":{"K":7,"e":{"K":8}}}'
        for (let mk of [(k) => [{ recurse: true }, k], (k) => ['d', { recurse: true }, k], (k) => [k, { recurse: true }, 'c']]) {
            let want = datas(await viaCreateParseStream(json, [deep], mk('K')))
            let got = datas(await viaCreateParseStream(json, [deep.replaceAll('"K"', '""')], mk('')))
            assert.ok(want.length > 0)
            assert.equal(JSON.stringify(got), JSON.stringify(want).replaceAll('"K"', '""'))
        }
        //根值為0, 空字串, false者亦送出; null無法送出
        for (let [t, want] of [['0', [0]], ['""', ['']], ['false', [false]], ['null', []], ['1 2', [1, 2]]]) {
            assert.deepEqual(datas(await viaCreateParseStream(json, [t], [])), want, t)
        }
        //建立後再改動傳入之陣列不影響過濾
        let f = ['a']
        let s = json.createParseStream(f)
        let got = []
        s.on('data', (d) => got.push(d))
        f[0] = 'd'
        s.end(text)
        assert.deepEqual(got, [1])
    })

    //R9-7: 給了而無效之filter同步拋固定訊息, 不含輸入值
    it('should throw a fixed message when filter is given but invalid', function() {
        for (let v of ['', 0, 1, true, false, {}, { length: 1, 0: 'a' }, () => {}, Symbol('s'), 1n]) {
            assert.throws(() => json.createParseStream(v), { message: 'invalid filter: must be a non-empty string or an array' })
        }
        // eslint-disable-next-line no-sparse-arrays
        for (let [v, i] of [[[null], 0], [['a', undefined], 1], [[1], 0], [['a', 'b', 2n], 2], [[Symbol('s')], 0], [['a', , 'b'], 1]]) {
            assert.throws(() => json.createParseStream(v), { message: `invalid filter[${i}]: must be a string, boolean, function or object` })
        }
    })

    //R9-8: parse與parseByStream之非字串輸入一律reject固定訊息(仍回傳Promise, 不同步拋錯); 空字串維持resolve {}
    it('should reject input that is not a string when parse and parseByStream', async function() {
        for (let fun of [json.parse, json.parseByStream]) {
            for (let v of [undefined, null, 0, 123, true, {}, [], ['1'], Buffer.from('[1]'), Object('{}'), Symbol('s'), 1n]) {
                let p = fun(v)
                assert.ok(p instanceof Promise)
                await assert.rejects(() => p, { message: 'invalid str: must be a string' })
            }
            assert.deepEqual(await fun(''), {})
        }
        await assert.rejects(() => json.parse('{bad'), { message: 'invalid str: must be a valid JSON text' })
    })

    //R9-9: 錯誤訊息只含位置, 不含輸入之字元; 位置為整份輸入之UTF-8位元組位置, 不受分段影響
    it('should report the byte position and no input characters in messages', async function() {
        let zh = String.fromCharCode(0x4e2d)
        let table = [
            ['{a:1}', 'character at position 1'],
            ['["' + zh + '",x]', 'character at position 7'], //該字佔3位元組
            ['["' + bs + 'q"]', 'character at position 3'],
            ['[1,2]]', 'token at position 5'],
            ['["ab" "cd"]', 'token at position 9'], //字串為其結尾引號
            ['["a' + bs + 'u0041" "' + zh + '"]', 'token at position 15'],
            ['["' + String.fromCharCode(0x7f) + '" 7]', 'token at position 5'], //其前之字元佔1至4位元組者
            ['["' + String.fromCharCode(0xe9) + '" 7]', 'token at position 6'],
            ['["' + String.fromCharCode(0x7ff) + '" 7]', 'token at position 6'],
            ['["' + String.fromCharCode(0x800) + '" 7]', 'token at position 7'],
            ['["' + String.fromCharCode(0xff01) + '" 7]', 'token at position 7'],
            ['["' + String.fromCodePoint(0x10000) + '" 7]', 'token at position 8'],
            ['[1 23 ]', 'token at position 4'], //數字為其最後一位
            ['[1 23x]', 'token at position 4'], //其後緊接無效字元者, 先報該數字
            ['{0a', 'token at position 1'],
            ['[1 true]', 'token at position 6'],
            ['[1 false]', 'token at position 7'],
            ['{"a":1,}', 'token at position 7'],
            ['{"a":}', 'token at position 5'],
            ['[1,]', 'token at position 3'],
            ['[1.]', 'number at position 2'],
            ['1.', 'number at position 1'],
            ['[2.x]', 'number at position 2'],
            ['[12,-.5 ]', 'number at position 6'],
        ]
        for (let [text, want] of table) {
            let msg = `Invalid JSON (Unexpected ${want})`
            await assert.rejects(() => json.parseByStream(text), { message: msg }, text)
            let buf = Buffer.from(text)
            let splits = [[text], text.split('')]
            for (let n = 1; n < buf.length; n++) splits.push([buf.subarray(0, n), buf.subarray(n)])
            for (let chunks of splits) {
                let errs = (await viaCreateParseStream(json, chunks)).filter((e) => e.type === 'error')
                assert.deepEqual(errs.map((e) => e.message), [msg], `${text} in ${chunks.length} chunks`)
            }
        }
        //跨多個分塊之長輸入
        let long = '["' + 'x'.repeat(40000) + '",' + zh.repeat(10000) + ']'
        await assert.rejects(() => json.parseByStream(long), { message: 'Invalid JSON (Unexpected character at position 40004)' })
        await assert.rejects(() => json.parseByStream('["' + zh.repeat(20000) + '" 7]'), { message: 'Invalid JSON (Unexpected token at position 60004)' })
    })

    //R9-12: 字串內之多位元組字元不完整者(Buffer片段), 其後之結構錯誤仍報正確位置; 完整字元被切在兩片段間者亦然
    it('should report the byte position after incomplete multi-byte characters', async function() {
        let q = 0x22
        let table = [ //[位元組, 出錯之token最後一個位元組之位置]; 解析器依首位元組取走整個字元, 故其後之引號亦屬該字元
            [[q, 0xe4, q, 0x61, q, 0x3a, 0x20, 0x31, 0x20, 0x20], 5],
            [[q, 0xf0, 0x7b, q, 0x6b, q, 0x3a, 0x5b, 0x5d, 0x20], 6],
            [[q, 0xdf, q, q, 0x3a, q, 0x61, q, 0x20], 4],
            [[0x5b, q, 0xe4, 0xb8, 0xad, q, 0x20, q, 0x61, q, 0x20, 0x31], 9],
            [[0x5b, q, 0xf0, 0x9f, 0x98, 0x80, 0xc3, 0xa9, q, 0x3a, 0x31, 0x5d], 9],
        ]
        for (let [bytes, pos] of table) {
            for (let n = 0; n < bytes.length; n++) {
                let chunks = [Buffer.from(bytes.slice(0, n)), Buffer.from(bytes.slice(n))]
                let errs = (await viaCreateParseStream(json, chunks)).filter((e) => e.type === 'error')
                assert.deepEqual(errs.map((e) => e.message), [`Invalid JSON (Unexpected token at position ${pos})`], `${bytes} cut at ${n}`)
            }
        }
    })

    //R9-10: 無效之UTF-8位元組: 只發一次error, 其後之片段不再處理
    it('should emit one error for invalid UTF-8 bytes', async function() {
        let bad = Buffer.from([0x5b, 0x22, 0xff, 0x22])
        let evs = await viaCreateParseStream(json, [Buffer.from(' '), bad, bad, Buffer.from(',1]')])
        assert.deepEqual(evs, [{ type: 'error', message: 'Invalid JSON (Invalid UTF-8 character at position 3)' }, { type: 'end' }])
        for (let n of [7, 8, 19, 108]) { //位置為多位數者
            let evs = await viaCreateParseStream(json, [Buffer.from('['), Buffer.concat([Buffer.from('"' + 'x'.repeat(n - 1)), Buffer.from([0xff])])])
            assert.deepEqual(evs[0], { type: 'error', message: `Invalid JSON (Invalid UTF-8 character at position ${n + 1})` })
        }
    })

    //R9-11: 暫停期間累積之資料於恢復後依序送出, 不逐筆搬移陣列
    it('should send buffered data in order after pause without shifting arrays', async function() {
        let N = 20000
        let shift = Array.prototype.shift
        let nShift = 0
        let got = []
        // eslint-disable-next-line no-extend-native
        Array.prototype.shift = function() {
            if (this.length > 100) nShift++
            return shift.apply(this)
        }
        try {
            let s = json.createParseStream([true])
            s.on('data', (d) => {
                got.push(d)
                if (got.length % 3000 === 0) { //送出途中再暫停
                    s.pause()
                    setImmediate(() => s.resume())
                }
            })
            s.pause()
            s.write('[' + Array.from({ length: N }, (_, i) => i).join(',') + ',')
            assert.equal(got.length, 0)
            let ended = new Promise((resolve) => s.on('end', resolve))
            s.resume()
            s.end('"last"]')
            await ended
        }
        finally {
            // eslint-disable-next-line no-extend-native
            Array.prototype.shift = shift
        }
        assert.equal(got.length, N + 1)
        assert.ok(got.every((v, i) => v === (i < N ? i : 'last')))
        assert.equal(nShift, 0)
        //銷毀後緩衝清空, 不再送出
        let t = through()
        let out = []
        t.on('data', (d) => out.push(d))
        t.pause()
        for (let i = 0; i < 5; i++) t.write(i)
        t.destroy()
        t.resume()
        assert.deepEqual(out, [])
    })

    //R9-13: 片段須為字串或Uint8Array(含Buffer), 後者以同一記憶體區段解讀; 其他型別發一次固定訊息之error(不含輸入值), 不靜默忽略亦不拋錯
    it('should emit one error for a chunk that is neither a string nor bytes', function() {
        let run = (chunks, last) => {
            let s = json.createParseStream([true])
            let evs = record(s)
            for (let c of chunks) s.write(c)
            if (last) s.end(...last)
            else s.end()
            return evs
        }
        let msg = 'Invalid JSON (Unexpected chunk: must be a string or Uint8Array)'
        let proxy = new Proxy({}, {
            get() {
                throw new Error('secret')
            }
        })
        let bads = [undefined, null, 123, 0, true, false, {}, [], [1, 2], new String('1'), () => {}, 1n, Symbol('s'), new ArrayBuffer(1), new DataView(new ArrayBuffer(1)), new Uint16Array([0x31]), new Int8Array([0x31]), new Uint8ClampedArray([0x31]), { [Symbol.toStringTag]: 'Uint8Array', length: 1, 0: 0x31 }, proxy]
        for (let [i, v] of bads.entries()) {
            assert.deepEqual(run(['[1,', v, '2]', v]), ['data:1', 'error:' + msg, 'end', 'close'], `case ${i}`)
            if (v !== undefined && v !== null && typeof v !== 'function') assert.deepEqual(run(['[1,'], [v]), ['data:1', 'error:' + msg, 'end', 'close'], `end case ${i}`)
        }
        let text = '["' + String.fromCharCode(0x4e2d) + '",2]'
        let bytes = new Uint8Array(Buffer.from(text))
        let part = new Uint8Array(Buffer.from('xx' + text + 'yy')).subarray(2, 2 + bytes.length) //區段之前後另有內容
        let other = vm.runInNewContext('(list) => Uint8Array.from(list)')([...bytes]) //另一執行環境
        let tagged = Object.defineProperty(new Uint8Array(bytes), Symbol.toStringTag, { value: 'X' })
        let want = ['data:' + String.fromCharCode(0x4e2d), 'data:2', 'end', 'close']
        assert.deepEqual(run([text]), want)
        for (let [i, v] of [bytes, part, other, tagged, Buffer.from(text), Buffer.from('xx' + text).subarray(2)].entries()) {
            assert.deepEqual(run([v]), want, `bytes ${i}`)
            assert.deepEqual(run([], [v]), want, `end bytes ${i}`)
            assert.deepEqual(run([v.subarray(0, 3), v.subarray(3)]), want, `split bytes ${i}`)
        }
    })

    //R9-14: 過濾之正則帶g或y者, 每次皆自0起比對, 不隔筆漏失; 使用端正則之lastIndex不變(含比對拋錯者)
    it('should match every key when a filter RegExp has the g or y flag', async function() {
        let text = '{"a1":1,"a2":2,"ba":3,"a3":{"a4":5},"b":4,"a5":6}'
        for (let [flags, n, want] of [['', 0, [1, 2, 6]], ['', 2, [1, 2, 6]], ['g', 0, [1, 2, 6]], ['y', 0, [1, 2, 6]], ['gy', 0, [1, 2, 6]], ['gi', 5, [1, 2, 6]], ['y', 2, [1, 2, 6]]]) {
            let rx = new RegExp('^a[125]', flags)
            rx.lastIndex = n
            assert.deepEqual(datas(await viaCreateParseStream(json, [text], [rx])), want, flags)
            assert.equal(rx.lastIndex, n, flags)
        }
        let rx = /^a/g
        assert.deepEqual(datas(await viaCreateParseStream(json, [text], [rx, rx])), [5])
        assert.deepEqual(datas(await viaCreateParseStream(json, ['{"x":{"a1":1},"y":{"a1":2},"a2":3}'], [{ recurse: true }, rx])), [1, 2, 3])
        assert.deepEqual(datas(await viaCreateParseStream(json, [text], [/a/y])), [1, 2, { a4: 5 }, 6]) //y者限自開頭起
        assert.deepEqual(datas(await viaCreateParseStream(json, [text], [Object.freeze(/^a1/)])), [1])
        rx.lastIndex = 3
        rx.exec = () => {
            throw new Error('exec')
        }
        assert.throws(() => json.createParseStream([rx]).write('{"a":1}'), { message: 'exec' })
        assert.equal(rx.lastIndex, 3)
    })

    //R9-15: 過濾函數回傳Promise(含thenable)者以固定訊息發一次error, 不視為選中; 其拒絕不成為未處理之拒絕, 不呼叫自訂thenable之then
    it('should emit one error when a filter function returns a promise', async function() {
        let nThen = 0
        let funs = [
            async () => false,
            async () => true,
            () => Promise.reject(new Error('rejected')),
            () => vm.runInNewContext('Promise.reject(new Error("other"))'),
            () => ({
                then: () => {
                    nThen++
                }
            }),
        ]
        let un = []
        let onUn = (e) => un.push(e.message)
        let olds = process.listeners('unhandledRejection')
        process.removeAllListeners('unhandledRejection')
        process.on('unhandledRejection', onUn)
        try {
            for (let [i, f] of funs.entries()) {
                for (let filter of [[f], [true, f], [{ recurse: true }, f]]) {
                    let s = json.createParseStream(filter)
                    let evs = record(s)
                    s.write('{"a":{"b":1},')
                    s.end('"c":{"b":2}}')
                    assert.deepEqual(evs, ['error:invalid filter: a function must not return a Promise', 'end', 'close'], `case ${i}`)
                }
            }
            await new Promise((resolve) => setTimeout(resolve, 10))
        }
        finally {
            process.removeAllListeners('unhandledRejection')
            olds.forEach((g) => process.on('unhandledRejection', g))
        }
        assert.deepEqual([un, nThen], [[], 0])
        assert.deepEqual(datas(await viaCreateParseStream(json, ['{"a":1,"b":2,"c":3}'], [(k) => (k === 'b' ? 0 : { k })])), [1, 3]) //其他回傳值以真假判斷
    })

    //R9-16: 銷毀後只發close: 其後之寫入、同一片段之其餘內容、結尾檢查皆不再發出任何事件, 亦不再呼叫過濾函數
    it('should emit nothing but close after destroy', function() {
        let text = '[1,2,3,x'
        for (let when of ['before', 'data', 'paused']) {
            let nCall = 0
            let s = json.createParseStream([() => {
                nCall++
                return true
            }])
            let evs = record(s)
            if (when === 'before') s.destroy()
            if (when === 'data') s.on('data', () => s.destroy())
            if (when === 'paused') s.pause()
            assert.equal(s.destroyed, when === 'before')
            s.write(text.slice(0, -1))
            if (when === 'paused') s.destroy()
            assert.equal(s.destroyed, true)
            assert.equal(nCall, { before: 0, data: 1, paused: 3 }[when])
            s.write('4,x')
            s.resume()
            s.end('5]')
            assert.equal(s.queue('x'), s) //銷毀後之queue亦回傳串流, 可續接呼叫
            assert.deepEqual(evs, { before: ['close'], data: ['data:1', 'close'], paused: ['close'] }[when], when)
        }
        //同一片段內其後有錯誤者
        let s = json.createParseStream([true])
        let evs = record(s)
        s.on('data', () => s.destroy())
        s.write(text)
        s.write(123)
        assert.deepEqual(evs, ['data:1', 'close'])
        //結尾才結算之頂層數字
        s = json.createParseStream([])
        evs = record(s)
        s.on('data', () => s.destroy())
        s.end('12')
        assert.deepEqual(evs, ['data:12', 'close'])
        //過濾函數內銷毀而又回傳Promise者
        s = json.createParseStream([async () => s.destroy()])
        evs = record(s)
        s.end('[1,2]')
        assert.deepEqual(evs, ['close'])
        //於error之處理函數內銷毀: 不再發header, footer, end
        for (let t of ['{"n":1,"list":[1', '{"list":[1],"n":1']) {
            s = JSONStream.parse('list.*')
            evs = record(s)
            s.on('header', () => evs.push('header'))
            s.on('footer', () => evs.push('footer'))
            s.on('error', () => s.destroy())
            s.end(t)
            assert.deepEqual(evs.slice(-2), ['error:Invalid JSON (Unexpected end of JSON input)', 'close'], t)
        }
    })

    //R9-17: write與end之參數同Node(含編碼參數之位置): 回呼於呼叫後以null或錯誤呼叫一次; end之undefined與null視為未給片段
    it('should call the callbacks of write and end once with null or the error', async function() {
        let tick = () => new Promise((resolve) => setImmediate(resolve))
        let mk = () => {
            let s = json.createParseStream([true])
            return { s, evs: record(s), calls: [] }
        }
        let cb = (o, name) => (...args) => o.calls.push([name, args.length, args[0] === null ? null : args[0].message])
        let o = mk()
        o.s.write('[1,', cb(o, 'w1'))
        o.s.write(Buffer.from('2,'), 'utf8', cb(o, 'w2'))
        o.s.write('3', 'utf8')
        o.s.write(',', 'utf8', 'not a function')
        assert.deepEqual([o.evs, o.calls], [['data:1', 'data:2', 'data:3'], []]) //不於呼叫當下
        o.s.end('4]', cb(o, 'e1'))
        assert.deepEqual(o.calls, [])
        await tick()
        assert.deepEqual(o.calls, [['w1', 1, null], ['w2', 1, null], ['e1', 1, null]])
        assert.deepEqual(o.evs, ['data:1', 'data:2', 'data:3', 'data:4', 'end', 'close'])
        for (let args of [[], [undefined], [null], [undefined, undefined], [undefined, 'fn'], ['fn'], [null, 'utf8', 'fn'], ['', 'utf8', 'fn'], ['', 'fn']]) {
            let o = mk()
            o.s.write('[1]')
            assert.ok(o.s.end(...args.map((v) => (v === 'fn' ? cb(o, 'e') : v))) === o.s)
            await tick()
            assert.deepEqual([o.evs, o.calls], [['data:1', 'end', 'close'], args.includes('fn') ? [['e', 1, null]] : []], String(args))
        }
        //失敗: 該次與其後之回呼皆得所發出之錯誤
        let msg = 'Invalid JSON (Unexpected character at position 1)'
        o = mk()
        o.s.write('[', cb(o, 'w1'))
        o.s.write('x', cb(o, 'w2'))
        o.s.write('1', cb(o, 'w3'))
        o.s.end(cb(o, 'e'))
        await tick()
        assert.deepEqual(o.calls, [['w1', 1, null], ['w2', 1, msg], ['w3', 1, msg], ['e', 1, msg]])
        o = mk()
        o.s.write(123, cb(o, 'w'))
        o.s.end('1', cb(o, 'e'))
        await tick()
        assert.deepEqual(o.calls.map((c) => c[2]), Array(2).fill('Invalid JSON (Unexpected chunk: must be a string or Uint8Array)'))
        o = mk()
        o.s.end('[1', cb(o, 'e'))
        await tick()
        assert.deepEqual(o.calls, [['e', 1, 'Invalid JSON (Unexpected end of JSON input)']])
        //於error之處理函數內銷毀者, 該次之回呼仍得所發出之錯誤
        for (let [name, m] of [['write', msg], ['end', 'Invalid JSON (Unexpected end of JSON input)']]) {
            let o = mk()
            o.s.on('error', () => o.s.destroy())
            o.s[name](name === 'write' ? '[x' : '[1', cb(o, name))
            await tick()
            assert.deepEqual(o.calls, [[name, 1, m]])
        }
        //結束或銷毀後: 片段不處理, 回呼得固定訊息
        let ignored = 'stream has ended or was destroyed: the input is ignored'
        for (let kind of ['end', 'destroy', 'pause and end']) {
            let o = mk()
            if (kind === 'pause and end') o.s.pause()
            if (kind === 'destroy') o.s.destroy()
            else o.s.end('[]')
            o.s.write('1', cb(o, 'w'))
            o.s.end('1', cb(o, 'e1'))
            o.s.end(cb(o, 'e2'))
            await tick()
            assert.deepEqual(o.calls, [['w', 1, ignored], ['e1', 1, ignored], ['e2', 1, ignored]], kind)
        }
        //write回傳是否可繼續寫入(未暫停)
        o = mk()
        assert.equal(o.s.write('['), true)
        o.s.pause()
        assert.equal(o.s.write('1'), false)
        //移植之through以預設函數使用者
        let t = through()
        let got = []
        t.on('data', (d) => got.push(d))
        t.on('end', () => got.push('end'))
        let r = await new Promise((resolve) => t.write(0, resolve))
        assert.deepEqual([got, r], [[0], null])
        r = await new Promise((resolve) => t.end(1, resolve))
        assert.deepEqual([got, r], [[0, 1, 'end'], null])
    })

})
