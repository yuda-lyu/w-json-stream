/* eslint-disable no-new-wrappers */
import assert from 'assert'
import { Readable } from 'stream'
import isobj from 'wsemi/src/isobj.mjs'
import isarr from 'wsemi/src/isarr.mjs'
import json from '../src/WJsonStream.mjs'
import { mkRng, genAnyValue } from './tools/fuzzJson.mjs'
import { diffStringifyByStream, diffStringify, diffCreateStringifyStream, refStringify, viaCreateStringifyStream } from './tools/parity.mjs'


//參考序列化(逐步依JSON.stringify之規則實作), 附可開啟之突變開關, 供驗證語料對各類差異是否有鑑別力
function refSer(v, t = {}) {
    let ln = String.fromCharCode(0x2028)
    function str(s) {
        if (t.rawString) return '"' + s + '"' //字串不跳脫(原版頂層字串之缺陷)
        let x = JSON.stringify(s)
        if (t.oldEscape) x = x.split(ln).join('\\u2028') //原版會多跳脫之字元(以U+2028代表)
        return x
    }
    function ser(holder, key) {
        let val = holder[key]
        if (val !== null && val !== undefined && typeof val.toJSON === 'function') {
            val = t.noToJSONKey ? val.toJSON() : val.toJSON(key)
        }
        if (typeof val === 'object' && val !== null && !t.noUnwrap) {
            if (val instanceof Number) val = Number(val)
            else if (val instanceof String) val = String(val)
            else if (val instanceof Boolean) val = Boolean.prototype.valueOf.call(val)
        }
        if (val === null) return 'null'
        let ty = typeof val
        if (ty === 'string') return str(val)
        if (ty === 'number') return Number.isFinite(val) ? String(val) : (t.rawNaN ? String(val) : 'null')
        if (ty === 'boolean') return String(val)
        if (ty === 'undefined' || ty === 'function' || ty === 'symbol') return undefined
        if (Array.isArray(val)) {
            let a = []
            for (let i = 0; i < val.length; i++) {
                let s = ser(val, String(i))
                a.push(s === undefined ? 'null' : s)
            }
            return '[' + a.join(',') + ']'
        }
        let parts = []
        for (let k of Object.keys(val)) {
            let s = ser(val, k)
            if (s === undefined) continue
            if (t.dropEmptyKey && k === '') continue
            parts.push(str(k) + ':' + s)
        }
        return '{' + parts.join(',') + '}'
    }
    return ser({ '': v }, '')
}


//規則帳本R2: stringifyByStream與createStringifyStream之輸出須與JSON.stringify逐位相同(JSON.stringify有定義之輸入)
describe(`unit-stringify-parity`, function() {

    //R2-1: 頂層原始值之輸出與JSON.stringify相同(字串須跳脫, NaN與±Infinity為null, -0為0, undefined/函數/Symbol為空字串)
    it(`should equal JSON.stringify when stringifyByStream of top-level primitives`, async function() {
        let ln = String.fromCharCode(0x2028)
        let table = [
            ['a"b', '"a\\"b"'],
            ['a\nb', '"a\\nb"'],
            ['a\\b', '"a\\\\b"'],
            ['', '""'],
            ['123', '"123"'],
            [ln, '"' + ln + '"'], //U+2028不跳脫(原版會跳脫)
            [NaN, 'null'],
            [Infinity, 'null'],
            [-Infinity, 'null'],
            [-0, '0'],
            [0, '0'],
            [1e21, '1e+21'],
            [true, 'true'],
            [false, 'false'],
            [null, 'null'],
            [undefined, ''],
            [function() {}, ''],
            [Symbol('x'), ''],
            [new Number(1), '1'],
            [new String('ab'), '"ab"'],
            [new Boolean(false), 'false'],
            [new Date(0), '"1970-01-01T00:00:00.000Z"'],
        ]
        for (let [v, want] of table) {
            let got = await json.stringifyByStream(v)
            assert.ok(got === want, `${String(v)}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`)
            let d = await diffStringifyByStream(json, v)
            assert.strictEqual(d, null)
        }
    })

    //R2-2: 空字串鍵須輸出為 "" 鍵(原版漏輸出鍵名而得 {1}、{"a":1,2} 等非法JSON), stringifyByStream與createStringifyStream皆然
    it(`should keep empty-string keys when stringifyByStream and createStringifyStream`, async function() {
        let cases = [
            [{ '': 1 }, '{"":1}'],
            [{ 'a': 1, '': 2 }, '{"a":1,"":2}'],
            [{ 'x': { '': [1, { '': 'v' }] } }, '{"x":{"":[1,{"":"v"}]}}'],
            [['', { '': '' }], '["",{"":""}]'],
            [{ '': undefined, 'a': 1 }, '{"a":1}'], //空字串鍵之值為undefined時略過, 其後逗號不得多出
            [{ 'a': 1, '': undefined }, '{"a":1}'],
        ]
        for (let [v, want] of cases) {
            assert.ok((await json.stringifyByStream(v)) === want, `stringifyByStream ${want}`)
            let r = await viaCreateStringifyStream(json, v)
            assert.ok(!r.threw && r.text === want, `createStringifyStream ${want}`)
            assert.strictEqual(JSON.stringify(v), want)
        }
    })

    //R2-3: toJSON須取得鍵名(物件成員為成員鍵, 陣列元素為索引字串, 根為空字串)
    it(`should pass the key to toJSON like JSON.stringify`, async function() {
        let calls = []
        let mk = () => ({
            toJSON: (k) => {
                calls.push(k)
                return 'k=' + k
            }
        })
        let v = { 'a': mk(), '': mk(), 'arr': [mk(), mk()] }
        let got = await json.stringifyByStream(v)
        assert.strictEqual(got, JSON.stringify(v))
        assert.deepStrictEqual(calls.slice(0, 4), ['a', '', '0', '1'])
        calls.length = 0
        assert.strictEqual(await json.stringifyByStream(mk()), '"k="') //根為空字串
        assert.deepStrictEqual(calls, [''])
    })

    //R2-4: Number/String/Boolean包裝物件取其原始值; 物件成員中undefined/函數/Symbol略過, 陣列中為null; 不可列舉與Symbol鍵不輸出
    it(`should unwrap boxed primitives and skip non-serializable members like JSON.stringify`, async function() {
        let o = {
            n: new Number(1.5),
            s: new String('ab'),
            b: new Boolean(true),
            f: function() {},
            y: Symbol('y'),
            u: undefined,
            arr: [function() {}, Symbol('z'), undefined, new Number(2)],
            d: new Date(0),
        }
        o[Symbol('k')] = 1
        Object.defineProperty(o, 'hidden', { value: 1, enumerable: false })
        let got = await json.stringifyByStream(o)
        assert.strictEqual(got, JSON.stringify(o))
        assert.strictEqual(got, '{"n":1.5,"s":"ab","b":true,"arr":[null,null,null,2],"d":"1970-01-01T00:00:00.000Z"}')
        //toJSON回傳之Symbol/函數/undefined亦略過(成員)或為null(陣列): 檢查toJSON之結果, 不是原值
        let tj = (v) => ({
            toJSON: () => v
        })
        let o2 = { a: tj(Symbol('s')), b: tj(function() {}), c: tj(undefined), d: tj(1), arr: [tj(Symbol('s')), tj(undefined), tj('x')] }
        assert.strictEqual(await json.stringifyByStream(o2), JSON.stringify(o2))
        assert.strictEqual(await json.stringifyByStream(o2), '{"d":1,"arr":[null,null,"x"]}')
        assert.strictEqual(await json.stringifyByStream(tj(Symbol('s'))), '') //根之toJSON回傳Symbol: JSON.stringify得undefined, 本套件為空字串
    })

    //R2-12: 共享參照(同一物件出現多處,非循環)須各自完整輸出, 不得被誤判為循環; 真正之循環(含間接)仍reject
    it(`should serialize shared references and reject real cycles`, async function() {
        let x = { v: 1 }
        let arr = [1, 2]
        let v = { a: x, b: x, c: [x, x, arr], d: arr, e: { f: x } }
        assert.strictEqual(await json.stringifyByStream(v), JSON.stringify(v))
        assert.strictEqual(await json.stringifyByStream([arr, arr, [arr]]), '[[1,2],[1,2],[[1,2]]]')
        let r = await viaCreateStringifyStream(json, v)
        assert.ok(!r.threw && r.text === JSON.stringify(v))
        let p = { name: 'p' }
        let q = { p }
        p.q = q //間接循環
        await assert.rejects(() => json.stringifyByStream(p))
        await assert.rejects(() => json.stringifyByStream([p]))
        let r2 = await viaCreateStringifyStream(json, { x, p })
        assert.ok(r2.threw)
    })

    //R2-13: Readable(字串模式)之多位元組字元被切在兩塊之間須還原(各塊獨立解碼會成為U+FFFD); 結尾殘留不完整位元組轉為U+FFFD; 每塊皆為完整字元者不受影響
    it(`should keep multi-byte characters split between chunks of a Readable value`, async function() {
        let mkStream = (bufs) => {
            let i = 0
            return new Readable({
                read() {
                    if (i >= bufs.length) {
                        this.push(null)
                        return
                    }
                    this.push(bufs[i++])
                }
            })
        }
        let splitBy = (buf, n) => {
            let out = []
            for (let i = 0; i < buf.length; i += n) out.push(buf.subarray(i, i + n))
            return out
        }
        let s = '中a' + String.fromCodePoint(0x1f600) + 'é'.repeat(20) + '中'.repeat(700) + String.fromCodePoint(0x1f600).repeat(300)
        let buf = Buffer.from(s)
        let want = JSON.stringify({ s })
        for (let n of [1, 2, 3, 4, 5, 7, 1000, 16383, 16384, 16385]) {
            let got = await json.stringifyByStream({ s: mkStream(splitBy(buf, n)) })
            assert.ok(got === want, `chunk size ${n}`)
        }
        //結尾殘留不完整之位元組(E4 B8, 為中之前兩個位元組): 轉為一個U+FFFD
        let bad = await json.stringifyByStream({ s: mkStream([Buffer.from('a'), Buffer.from([0xe4, 0xb8])]) })
        assert.ok(bad === '{"s":"a' + String.fromCharCode(0xfffd) + '"}')
        //每塊為字串(已設encoding)時照常輸出, 並與其他成員之順序正確
        let rs = new Readable({
            read() {
                this.push('x"y')
                this.push(null)
            }
        })
        rs.setEncoding('utf8')
        assert.strictEqual(await json.stringifyByStream({ a: 1, s: rs, b: 2 }), '{"a":1,"s":"x\\"y","b":2}')
    })

    //R2-14: toJSON回傳Promise時(串流特性, 與JSON.stringify不同: 後者視為物件輸出{})等待其結果; 根值為Promise亦然
    it(`should await a promise returned by toJSON (documented difference)`, async function() {
        assert.strictEqual(await json.stringifyByStream({ a: { toJSON: () => Promise.resolve(1) } }), '{"a":1}')
        assert.strictEqual(await json.stringifyByStream({ toJSON: () => Promise.resolve([1, 'x']) }), '[1,"x"]')
        assert.strictEqual(await json.stringifyByStream(Promise.resolve({ k: 'v' })), '{"k":"v"}')
    })

    //R2-5: 輸出之字元跳脫與JSON.stringify相同(U+007F、U+2028、U+FFFD、U+FFFF不跳脫; 孤立代理跳脫為小寫十六進位; 控制字元跳脫)
    it(`should escape characters exactly like JSON.stringify`, async function() {
        let units = [0x00, 0x08, 0x1f, 0x22, 0x5c, 0x7f, 0x9f, 0xad, 0x2028, 0x2029, 0xfeff, 0xfffd, 0xffff, 0xd800, 0xdc00, 0xdbff, 0xdfff]
        let s = units.map((u) => String.fromCharCode(u)).join('')
        let v = { [s]: [s, { k: s }] }
        let got = await json.stringifyByStream(v)
        assert.ok(got === JSON.stringify(v))
        let r = await viaCreateStringifyStream(json, v)
        assert.ok(r.text === JSON.stringify(v))
        let emoji = String.fromCodePoint(0x1f600)
        assert.ok((await json.stringifyByStream({ e: emoji })) === JSON.stringify({ e: emoji })) //成對之代理對不跳脫
    })

    //R2-6: 刻意與JSON.stringify不同之處: 頂層undefined/函數/Symbol回傳''而非undefined; 序列化失敗(循環參照、BigInt)reject而非同步拋錯; 根toJSON拋錯亦reject
    it(`should return empty string for non-serializable top-level and reject for failures`, async function() {
        assert.strictEqual(await json.stringifyByStream(undefined), '')
        let circ = {}
        circ.self = circ
        await assert.rejects(() => json.stringifyByStream(circ))
        await assert.rejects(() => json.stringifyByStream(1n))
        await assert.rejects(() => json.stringifyByStream({ a: 1n }))
        let bad = {
            toJSON: () => {
                throw new Error('boom')
            }
        }
        let p = json.stringifyByStream(bad) //須回傳Promise而非同步拋錯
        assert.ok(p && typeof p.then === 'function')
        await assert.rejects(() => p, /boom/)
        //一律回傳Promise(含原始值與undefined)
        for (let v of [1, 'a', null, undefined, true, {}, []]) {
            assert.ok(json.stringifyByStream(v) instanceof Promise, `typeof ${typeof v}`)
        }
        //BigInt與toJSON拋錯之函數(原始值路徑): 亦回傳rejected Promise, 不同步拋錯
        let pb = json.stringifyByStream(1n)
        assert.ok(pb instanceof Promise)
        await assert.rejects(() => pb)
        let fn = function() {}
        fn.toJSON = () => {
            throw new Error('boom-fn')
        }
        let pf = json.stringifyByStream(fn)
        assert.ok(pf instanceof Promise)
        await assert.rejects(() => pf, /must be serializable to JSON/) //o2j之固定訊息(不帶原生錯誤文字)
    })

    //R2-7: stringify(Promise版, 以o2j實作)與JSON.stringify相同, 失敗與無法序列化之頂層值回傳''(此函數既有之失敗通道)
    it(`should equal JSON.stringify and return empty string on failure when stringify`, async function() {
        assert.strictEqual(await json.stringify(undefined), '')
        assert.strictEqual(await json.stringify(function() {}), '')
        assert.strictEqual(await json.stringify(Symbol('x')), '')
        assert.strictEqual(await json.stringify(1n), '')
        let circ = {}
        circ.self = circ
        assert.strictEqual(await json.stringify(circ), '')
        assert.strictEqual(await json.stringify({ a: [1, 'b', null], c: NaN }), '{"a":[1,"b",null],"c":null}')
        assert.ok(json.stringify(1) instanceof Promise)
    })

    //R2-11: 原始值不起串流, 於同一微任務序內即完成(與已決議之Promise競賽仍勝出); 物件/陣列走串流, 須等其後之tick
    it(`should settle primitives at once without starting a stream`, async function() {
        for (let v of ['abc', '', 0, NaN, true, null, undefined, function() {}, Symbol('s')]) {
            let r = await Promise.race([json.stringifyByStream(v), Promise.resolve('PENDING')])
            assert.notStrictEqual(r, 'PENDING', `${String(v)}`)
        }
        let r = await Promise.race([json.stringifyByStream({ a: 1 }), Promise.resolve('PENDING')])
        assert.strictEqual(r, 'PENDING') //物件走串流(以setImmediate推進), 不會在同一微任務序內完成
        assert.strictEqual(await json.stringifyByStream({ a: 1 }), '{"a":1}')
    })

    //R2-10: 串流特性(刻意與JSON.stringify不同, 須保留): 值為Promise或thenable時等待其結果, 值為Readable時讀取其內容(物件模式為陣列, 字串模式為字串且須跳脫)
    it(`should keep stream features: Promise, thenable and Readable values`, async function() {
        let thenable = {
            then: (resolve) => Promise.resolve(resolve('x"y')) //thenable之then須回傳Promise(原作者實作之限制, 非本套件改動)
        }
        let got = await json.stringifyByStream({ a: Promise.resolve(1), b: thenable, c: [Promise.resolve({ '': 2 })] })
        assert.strictEqual(got, '{"a":1,"b":"x\\"y","c":[{"":2}]}')
        let objStream = Readable.from([1, { a: 2 }, 'z'])
        assert.strictEqual(await json.stringifyByStream({ s: objStream }), '{"s":[1,{"a":2},"z"]}')
        let strStream = new Readable({
            read() {
                this.push('ab"')
                this.push('c\n')
                this.push(null)
            }
        })
        assert.strictEqual(await json.stringifyByStream({ s: strStream }), '{"s":"ab\\"c\\n"}')
        let r = await viaCreateStringifyStream(json, { p: Promise.resolve(true) })
        assert.ok(!r.threw && r.text === '{"p":true}')
    })

    //R2-8: 隨機對拍10000例(含上述各邊界), stringifyByStream、stringify、createStringifyStream皆須與JSON.stringify相同
    it(`should equal JSON.stringify over 10000 random values`, async function() {
        let r = mkRng(20261206)
        let nStream = 0
        let nObj = 0
        for (let i = 0; i < 10000; i++) {
            let v = genAnyValue(r, 3)
            let d = await diffStringifyByStream(json, v)
            assert.strictEqual(d, null, `case ${i} stringifyByStream: ${d}`)
            d = await diffStringify(json, v)
            assert.strictEqual(d, null, `case ${i} stringify: ${d}`)
            nStream++
            if (isobj(v) || isarr(v)) {
                d = await diffCreateStringifyStream(json, v)
                assert.strictEqual(d, null, `case ${i} createStringifyStream: ${d}`)
                nObj++
            }
        }
        assert.strictEqual(nStream, 10000)
        assert.ok(nObj > 3000, `nObj=${nObj}`) //須有足夠多之物件/陣列案
    })

    //R2-9: 對拍自驗(鑑別力): 參考序列化無突變時與JSON.stringify逐位相同; 每種突變(漏空字串鍵、NaN原樣、字串不跳脫、toJSON無鍵名、包裝物件不展開、多跳脫字元)皆須被同一組語料抓到
    it(`should detect each planted difference over the same corpus (discrimination)`, async function() {
        let toggles = ['dropEmptyKey', 'rawNaN', 'rawString', 'noToJSONKey', 'noUnwrap', 'oldEscape']
        let found = Object.fromEntries(toggles.map((k) => [k, 0]))
        let r = mkRng(20261206)
        for (let i = 0; i < 10000; i++) {
            let v = genAnyValue(r, 3)
            let ref = refStringify(v)
            if (ref.threw) continue
            assert.strictEqual(refSer(v), ref.text, `reference serializer case ${i}`) //無突變之參考序列化即JSON.stringify
            for (let k of toggles) {
                let m = refSer(v, { [k]: true })
                if (m !== ref.text) found[k]++
            }
        }
        for (let k of toggles) {
            assert.ok(found[k] > 0, `corpus can not observe mutation ${k}`)
        }
    })

})
