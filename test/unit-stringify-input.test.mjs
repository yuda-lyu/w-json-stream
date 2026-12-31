/* eslint-disable no-new-wrappers */
import assert from 'assert/strict'
import vm from 'vm'
import { spawnSync } from 'child_process'
import { fileURLToPath } from 'url'
import json from '../src/WJsonStream.mjs'
import JsonStreamStringify from '../src/JsonStreamStringify.mjs'
import { viaCreateStringifyStream } from './tools/parity.mjs'


let MSG = 'invalid data: must be serializable to JSON'

class Pt {
    constructor() {
        this.a = 1
    }
}

//以Promise取結果: ['ok', 文字]或['fail']
let settle = async (fun) => {
    try {
        return ['ok', await fun()]
    }
    catch (err) {
        return ['fail', err.message]
    }
}


//規則帳本R2: stringify, stringifyByStream, createStringifyStream三者之輸入範圍與失敗方式
describe('unit-stringify-input', function() {

    //R2-15: createStringifyStream之輸入範圍與stringify相同: Date, 包裝物件, 類別實例, 帶標籤之物件與陣列, 原始值皆可, 逐值與JSON.stringify相同
    it('should accept every input that JSON.stringify can serialize when createStringifyStream', async function() {
        let taggedArray = [1]
        taggedArray[Symbol.toStringTag] = 'X'
        let fn = function() {}
        fn.toJSON = () => ({ a: 1 })
        let nul = Object.create(null)
        nul.k = 'v'
        let vs = [
            new Date(0), new Date(NaN), new Number(1.5), new String('ab'), new Boolean(false), new Pt(),
            { [Symbol.toStringTag]: 'X', a: 1 }, taggedArray, nul, new Map([[1, 2]]), new Uint8Array([1, 2]), /re/g, new Error('e'),
            'a"b', '', 0, -0, 1e21, NaN, Infinity, true, false, null, fn, {}, [],
        ]
        for (let v of vs) {
            let want = JSON.stringify(v)
            let r = await viaCreateStringifyStream(json, v)
            assert.deepEqual([r.threw, r.text], [false, want], String(want))
            assert.equal(await json.stringifyByStream(v), want)
            assert.equal(await json.stringify(v), want)
        }
    })

    //R2-16: JSON.stringify得undefined者(undefined, 函數, Symbol, toJSON得undefined): createStringifyStream同步拋固定訊息, 其餘兩者為空字串
    it('should throw a fixed message when createStringifyStream of input without JSON form', async function() {
        let vs = [undefined, function() {}, Symbol('s'), { toJSON: () => undefined }, { toJSON: () => Symbol('s') }, { toJSON: () => () => 1 }]
        for (let v of vs) {
            assert.equal(JSON.stringify(v), undefined)
            assert.throws(() => json.createStringifyStream(v), { message: MSG }, typeof v)
            assert.equal(await json.stringify(v), '')
            assert.equal(await json.stringifyByStream(v), '')
        }
        assert.throws(() => json.createStringifyStream(), { message: MSG })
    })

    //R2-17: stringify與stringifyByStream對同一輸入同為成功或同為失敗(JSON.stringify拋錯者皆reject, 不再以空字串表示)
    it('should succeed or fail together when stringify and stringifyByStream', async function() {
        let circ = {}
        circ.self = circ
        let bad = {
            toJSON() {
                throw new Error('boom')
            }
        }
        let vs = [circ, [circ], 1n, { a: 1n }, Object(1n), [Object(1n)], bad, { a: bad }, {
            get g() {
                throw new Error('gt')
            }
        }, { a: 1 }, undefined, null, 'x', new Date(NaN)]
        for (let v of vs) {
            let ref = 'ok'
            try {
                JSON.stringify(v)
            }
            catch {
                ref = 'fail'
            }
            let a = await settle(() => json.stringify(v))
            let b = await settle(() => json.stringifyByStream(v))
            assert.deepEqual([a[0], b[0]], [ref, ref])
            if (ref === 'ok') assert.equal(a[1], b[1])
            else assert.equal(a[1], MSG)
        }
        for (let mk of [(x) => ({ a: x }), (x) => [x]]) { //包裝物件與原始值以同一原因失敗
            let [e1, e2] = await Promise.all([1n, Object(1n)].map((x) => json.stringifyByStream(mk(x)).then(() => null, (e) => e)))
            assert.match(e1.message, /bigint/i)
            assert.equal(e2.message, e1.message)
        }
        for (let v of [{ undefined: 1, b: 2 }, { b: { undefined: { undefined: null } } }, [{ undefined: [] }]]) { //鍵名為undefined者為一般成員
            assert.equal(await json.stringifyByStream(v), JSON.stringify(v))
        }
        //原因以cause附上, 訊息不含其文字
        let err = await json.stringify(bad).then(() => null, (e) => e)
        assert.ok(err.cause instanceof Error)
    })

    //R2-18: toJSON每個值只讀一次, 以原值為this呼叫
    it('should read toJSON only once like JSON.stringify', async function() {
        let mk = () => {
            let n = 0
            return {
                v: {
                    get toJSON() {
                        n++
                        let k = n
                        return function() {
                            return [k, this === undefined]
                        }
                    }
                },
                count: () => n
            }
        }
        for (let wrap of [(v) => v, (v) => ({ a: v }), (v) => [v]]) {
            let ref = mk()
            let want = JSON.stringify(wrap(ref.v))
            let a = mk()
            assert.equal(await json.stringifyByStream(wrap(a.v)), want)
            assert.equal(a.count(), ref.count())
            let b = mk()
            assert.equal((await viaCreateStringifyStream(json, wrap(b.v))).text, want)
            assert.equal(b.count(), 1)
        }
    })

    //R2-19: 原始值之原型有toJSON時與JSON.stringify相同(只有BigInt之原始值會呼叫, 含0n): 分別於有定義、未定義之子行程各跑一次
    it('should treat toJSON of primitive prototypes like JSON.stringify', function() {
        let fp = fileURLToPath(new URL('./tools/primitiveToJson.mjs', import.meta.url))
        for (let mode of ['none', 'bigint', 'all']) {
            let r = spawnSync(process.execPath, [fp, mode], { encoding: 'utf8', windowsHide: true, timeout: 60000 })
            assert.equal(r.status, 0, r.stderr)
            assert.deepEqual(JSON.parse(r.stdout), { mode, cases: 24, diffs: [] })
        }
    })

    //R2-20: thenable之then不須回傳Promise; 同步拋錯、拒絕、重複呼叫、解析為另一thenable者依Promise.resolve之規則
    it('should await any thenable by the rules of Promise.resolve', async function() {
        let th = (v) => ({
            then: (resolve) => {
                resolve(v)
            }
        })
        assert.equal(await json.stringifyByStream({ a: th(42), b: [th({ c: th('x') })], d: th(th(1)) }), '{"a":42,"b":[{"c":"x"}],"d":1}')
        assert.equal(await json.stringifyByStream(th([1])), '[1]')
        assert.equal(await json.stringifyByStream({ toJSON: () => th(7) }), '7')
        assert.equal(await json.stringifyByStream({
            a: {
                then: (resolve, reject) => {
                    resolve(1)
                    resolve(2)
                    reject(new Error('no'))
                }
            }
        }), '{"a":1}')
        await assert.rejects(() => json.stringifyByStream({
            a: {
                then: () => {
                    throw new Error('sync')
                }
            }
        }), /^Error: sync$/)
        await assert.rejects(() => json.stringifyByStream({
            a: {
                then: (resolve, reject) => {
                    reject(new Error('rej'))
                }
            }
        }), /^Error: rej$/)
    })

    //R2-21: 資料內已拒絕而尚未輪到之Promise(前面有其他成員)不得成為未處理之拒絕, 由回傳之Promise以其原因reject
    it('should reject with the reason when a promise further in the data is already rejected', async function() {
        let un = []
        let olds = process.listeners('unhandledRejection')
        process.removeAllListeners('unhandledRejection')
        process.on('unhandledRejection', (e) => un.push(e.message))
        try {
            await assert.rejects(() => json.stringifyByStream({ a: 1, b: [2, 3], c: { d: Promise.reject(new Error('pr')) } }), /^Error: pr$/)
            await new Promise((resolve) => setTimeout(resolve, 10))
        }
        finally {
            process.removeAllListeners('unhandledRejection')
            olds.forEach((f) => process.on('unhandledRejection', f))
        }
        assert.deepEqual(un, [])
    })

    //R2-22: 走訪次數與資料量成正比: 鍵數或層數放大10倍時, 陣列搬移類方法(shift, unshift, splice, indexOf)之呼叫數不隨之增加; 輸出與JSON.stringify相同
    it('should not walk data with array shifting when stringifying wide or deep data', async function() {
        let names = ['shift', 'unshift', 'splice', 'indexOf']
        let olds = names.map((n) => Array.prototype[n])
        let big = 0 //對長度逾100之陣列呼叫之次數
        let wide = {}
        for (let i = 0; i < 20000; i++) wide['k' + i] = i
        let deep = 1
        for (let i = 0; i < 3000; i++) deep = i % 2 ? { a: deep } : [deep]
        let out = []
        names.forEach((n, i) => {
            // eslint-disable-next-line no-extend-native
            Array.prototype[n] = function(...args) {
                if (this.length > 100) big++
                return olds[i].apply(this, args)
            }
        })
        try {
            out = [await json.stringifyByStream(wide), await json.stringifyByStream(deep)]
        }
        finally {
            names.forEach((n, i) => {
                // eslint-disable-next-line no-extend-native
                Array.prototype[n] = olds[i]
            })
        }
        assert.ok(out[0] === JSON.stringify(wide), 'wide output differs')
        assert.ok(out[1] === JSON.stringify(deep), 'deep output differs')
        assert.equal(big, 0)
    })

    //R2-23: 直接使用JsonStreamStringify時, 循環參照改寫之$ref與replacer所得之path皆由根至目前位置依序排列
    it('should build paths from the root when cycle or replacer of JsonStreamStringify is used', async function() {
        let read = (...args) => new Promise((resolve, reject) => {
            let t = ''
            new JsonStreamStringify(...args).on('data', (c) => {
                t += c
            }).on('error', reject).on('end', () => resolve(t))
        })
        let v = { a: { b: [0, { c: 2 }] } }
        v.a.b[1].up = v.a
        v.a.b[1].me = v.a.b[1]
        v.root = v
        let ref = (s) => ({ $ref: s })
        assert.equal(await read(v, null, null, true), JSON.stringify({ a: { b: [0, { c: 2, up: ref('$["a"]'), me: ref('$["a"]["b"][1]') }] }, root: ref('$') }))
        let paths = []
        await read({ a: { b: [{ c: 1 }] } }, (k, x, s) => {
            paths.push(s.path().join('/') + ':' + k)
            return x
        })
        assert.deepEqual(paths, [':undefined', ':a', 'a:b', 'a/b:0', 'a/b/0:c'])
    })

    //R2-24: 根值為Promise(或thenable, 或toJSON回傳者)而解析出沒有JSON可送出之值: createStringifyStream發一次固定訊息之error後close, 不發end與data; stringifyByStream同直接給該值, 為空字串
    it('should emit a fixed error when the root promise gives a value without JSON form', async function() {
        let run = (v) => new Promise((resolve) => {
            let evs = []
            let s = json.createStringifyStream(v)
            for (let ev of ['data', 'end']) s.on(ev, () => evs.push(ev))
            s.on('error', (e) => evs.push(e.message))
            s.on('close', () => setTimeout(() => resolve(evs), 5))
        })
        let f = () => {}
        f.toJSON = () => Promise.resolve(undefined)
        let mks = [
            () => Promise.resolve(undefined),
            () => Promise.resolve(() => 1),
            () => Promise.resolve(Symbol('s')),
            () => Promise.resolve({ toJSON: () => undefined }),
            () => ({ then: (resolve) => resolve(undefined) }),
            () => ({ toJSON: () => Promise.resolve(undefined) }),
            () => f,
        ]
        for (let [i, mk] of mks.entries()) {
            assert.deepEqual(await run(mk()), [MSG], `case ${i}`)
            assert.equal(await json.stringifyByStream(mk()), '', `case ${i}`)
        }
        for (let v of [null, 0, false, '']) assert.equal((await viaCreateStringifyStream(json, Promise.resolve(v))).text, JSON.stringify(v)) //假值有其JSON
        assert.equal((await viaCreateStringifyStream(json, { a: Promise.resolve(undefined), b: [Promise.resolve(undefined)] })).text, '{"b":[null]}') //內層者同JSON.stringify之成員
    })

    //R2-25: 根值為有toJSON之函數與BigInt(經原型): toJSON之結果為Promise者等待之, 與createStringifyStream相同; toJSON只讀一次, 以原值為this、空字串為鍵呼叫; stringify(同步)不等待
    it('should await a promise given by toJSON of a root function or bigint', async function() {
        let nRead = 0
        let args = []
        let f = function() {}
        Object.defineProperty(f, 'toJSON', {
            get: () => {
                nRead++
                return function(...as) {
                    args.push(this === f, as)
                    return Promise.resolve({ a: [1] })
                }
            }
        })
        assert.equal(await json.stringifyByStream(f), '{"a":[1]}')
        assert.deepEqual([nRead, args], [1, [true, ['']]])
        assert.equal((await viaCreateStringifyStream(json, f)).text, '{"a":[1]}')
        assert.equal(await json.stringify(f), JSON.stringify(f))
        assert.equal(JSON.stringify(f), '{}')
        let g = () => {}
        g.toJSON = vm.runInNewContext('() => [1]') //另一執行環境之函數
        assert.equal(await json.stringifyByStream(g), JSON.stringify(g))
        g.toJSON = 1 //不是函數者同沒有toJSON
        assert.equal(await json.stringifyByStream(g), '')
        try {
            // eslint-disable-next-line no-extend-native
            BigInt.prototype.toJSON = function() {
                return Promise.resolve(`n${this}`)
            }
            for (let v of [0n, 5n]) {
                assert.equal(await json.stringifyByStream(v), `"n${v}"`)
                assert.equal((await viaCreateStringifyStream(json, v)).text, `"n${v}"`)
            }
        }
        finally {
            delete BigInt.prototype.toJSON
        }
    })

    //R2-26: stringifyByStream之根值失敗時以原因本身拒絕, 與位於內層者相同, 不同步拋錯; 原因為假值者改以固定訊息之Error回報(createStringifyStream之同步拋錯亦同)
    it('should reject with the reason itself when the root value fails', async function() {
        let reason = (v) => json.stringifyByStream(v).then(() => null, (e) => e)
        let boom = new Error('boom')
        let mk = (x) => Object.assign(() => {}, {
            toJSON() {
                throw x
            }
        })
        let getter = Object.defineProperty(() => {}, 'toJSON', {
            get() {
                throw boom
            }
        })
        let rej = () => Object.assign(() => {}, { toJSON: () => Promise.reject(boom) })
        for (let v of [mk(boom), { x: mk(boom) }, { toJSON: mk(boom).toJSON }, getter, rej(), { x: rej() }]) {
            assert.ok(await reason(v) === boom)
        }
        assert.deepEqual([(await reason(1n)).message, (await reason(1n)).cause], [(await reason({ a: 1n })).message, undefined])
        for (let x of [undefined, null, 0, '']) {
            for (let v of [mk(x), { toJSON: mk(x).toJSON }]) {
                let e = await reason(v)
                assert.deepEqual([e instanceof Error, e.message], [true, MSG], String(x))
                assert.throws(() => json.createStringifyStream(v), { message: MSG }, String(x))
            }
        }
        let { proxy, revoke } = Proxy.revocable(() => {}, {})
        revoke()
        assert.ok(await reason(proxy) instanceof TypeError)
    })

})
