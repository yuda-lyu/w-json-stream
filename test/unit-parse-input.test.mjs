import assert from 'assert/strict'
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

})
