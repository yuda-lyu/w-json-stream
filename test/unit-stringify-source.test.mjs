import assert from 'assert/strict'
import { Readable } from 'stream'
import json from '../src/WJsonStream.mjs'
import JsonStreamStringify from '../src/JsonStreamStringify.mjs'
import destroyStream from '../src/destroyStream.mjs'
import { mkRng, ri } from './tools/fuzzJson.mjs'


let tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))

//收集測試期間之未處理拒絕與例外(mocha不把未處理之拒絕判為失敗, 故自行收集)
async function collectUnhandled(fun) {
    let out = []
    let onErr = (err) => out.push(String(err && err.message))
    let evs = ['unhandledRejection', 'uncaughtException']
    let olds = evs.map((ev) => process.listeners(ev))
    evs.forEach((ev) => {
        process.removeAllListeners(ev)
        process.on(ev, onErr)
    })
    try {
        await fun()
        await tick(20)
    }
    finally {
        evs.forEach((ev, i) => {
            process.removeAllListeners(ev)
            olds[i].forEach((f) => process.on(ev, f))
        })
    }
    return out
}

//讀取輸出串流並記錄事件; 於close、或逾時(懸置)時回傳
function watch(s, { once = false, ms = 1500 } = {}) {
    let r = { text: '', errors: [], ended: false, closed: false, dataAfterError: 0, timeout: false }
    return new Promise((resolve) => {
        let timer = setTimeout(() => {
            r.timeout = true
            resolve(r)
        }, ms)
        s.on('data', (c) => {
            r.text += c
            if (r.errors.length > 0) r.dataAfterError++
        })
        s[once ? 'once' : 'on']('error', (e) => r.errors.push(e))
        s.on('end', () => {
            r.ended = true
        })
        s.on('close', () => {
            r.closed = true
            clearTimeout(timer)
            setTimeout(() => resolve(r), 10) //其後若仍有事件亦記得到
        })
    })
}

//依序送出chunks之來源; after為全部送出後之處置
function mkSource(chunks, after = (s) => s.push(null), opt = {}) {
    let i = 0
    return new Readable({
        ...opt,
        read() {
            if (i < chunks.length) {
                this.push(chunks[i++])
                return
            }
            after(this)
        },
    })
}

//來源串流各事件之監聽器數
let counts = (s) => ['error', 'end', 'close', 'readable', 'data'].map((ev) => s.listenerCount(ev)).join(',')


//規則帳本R8: 序列化之失敗出口與來源串流之收尾
describe('unit-stringify-source', function() {

    //各種不可再讀之來源: [名稱, 產生來源, 訊息]
    let bads = [
        ['ended', async () => {
            let s = mkSource(['x'], undefined, { autoDestroy: false })
            s.resume()
            await new Promise((resolve) => s.on('end', resolve))
            return s
        }, /^Readable Stream has ended before it was serialized\. All stream data have been lost$/],
        ['ended and destroyed', async () => {
            let s = mkSource(['x'])
            s.resume()
            await new Promise((resolve) => s.on('close', resolve))
            return s
        }, /^Readable Stream has ended before it was serialized\. All stream data have been lost$/],
        ['destroyed', async () => {
            let s = mkSource(['x'])
            s.destroy()
            await tick()
            return s
        }, /^Readable Stream was destroyed before it ended$/],
        ['errored', async () => {
            let s = mkSource(['x'])
            s.on('error', () => {})
            s.destroy(new Error('first'))
            await tick()
            return s
        }, /^first$/],
        ['flowing', async () => {
            let s = new Readable({ read() {} })
            s.resume()
            await tick()
            return s
        }, /^Readable Stream is in flowing mode, data may have been lost$/],
        ['closed', async () => Object.defineProperty(new Readable({ read() {} }), 'closed', { value: true }), /^Readable Stream was destroyed before it ended$/], //只標示closed之實作
        ['error while waiting', async () => mkSource(['x'], (s) => setImmediate(() => s.destroy(new Error('late')))), /^late$/],
        ['destroyed while waiting', async () => mkSource(['x'], (s) => setImmediate(() => s.destroy())), /^Readable Stream was destroyed before it ended$/],
        ['error twice', async () => mkSource(['x'], (s) => setImmediate(() => {
            s.emit('error', new Error('one'))
            s.emit('error', new Error('two'))
        })), /^one$/],
        ['object mode error', async () => mkSource([{ a: 1 }], (s) => setImmediate(() => s.destroy(new Error('obj'))), { objectMode: true }), /^obj$/],
        ['destroyed but never closed', async () => new Readable({ read() {}, destroy() {} }).destroy(), /^Readable Stream was destroyed before it ended$/], //釋放資源未完成者, 不會再有任何事件
    ]
    //來源於資料中之位置
    let places = [
        ['member', (s) => ({ a: 1, s, b: 2 })],
        ['nested', (s) => ({ a: { b: { s } }, c: [3] })],
        ['array', (s) => [1, [s], 2]],
        ['promise', (s) => ({ p: Promise.resolve({ s }) })],
        ['toJSON', (s) => ({ p: { toJSON: () => ({ s }) } })],
    ]

    //R8-1: 任何來源失敗: error恰一次, 其後無data, 不發end而發close, 沒有未處理之例外或拒絕; 以on與once監聽皆然; stringifyByStream以同一原因reject
    for (let [name, mk, rx] of bads) {
        it(`should emit exactly one error and close when source is ${name}`, async function() {
            let un = await collectUnhandled(async () => {
                for (let [place, wrap] of places) {
                    for (let once of [false, true]) {
                        let r = await watch(json.createStringifyStream(wrap(await mk())), { once })
                        assert.equal(r.timeout, false, `${place} hung`)
                        assert.equal(r.errors.length, 1, `${place} errors=${r.errors.length}`)
                        assert.match(r.errors[0].message, rx, place)
                        assert.deepEqual([r.ended, r.closed, r.dataAfterError], [false, true, 0], place)
                    }
                    let p = json.stringifyByStream(wrap(await mk()))
                    let got = await Promise.race([p.then(() => 'resolved', (e) => e.message), tick(1500).then(() => 'PENDING')])
                    assert.match(got, rx, `${place} stringifyByStream`)
                }
            })
            assert.deepEqual(un, [])
        })
    }

    //R8-2: 根值即為不可讀之來源時同步拋錯(建構時即可判定), stringifyByStream則reject
    it('should throw at once when the root source is not readable', async function() {
        for (let i of [0, 2, 3, 4]) {
            let [name, mk, rx] = bads[i]
            let s = await mk()
            let before = counts(s)
            assert.throws(() => json.createStringifyStream(s), { message: rx }, name)
            await assert.rejects(() => json.stringifyByStream(s), { message: rx }, name)
            assert.equal(counts(s), before, name)
        }
    })

    //R8-3: 同一來源第一次失敗後再序列化一次: 仍以同一原因失敗, 不懸置
    it('should fail again with the same reason when the failed source is serialized again', async function() {
        let s = mkSource(['x'], (s) => setImmediate(() => s.destroy(new Error('boom'))))
        for (let i = 0; i < 3; i++) {
            let got = await Promise.race([json.stringifyByStream({ s }).then(() => 'resolved', (e) => e.message), tick(1000).then(() => 'PENDING')])
            assert.equal(got, 'boom', `round ${i}`)
        }
    })

    //R8-4: 多個來源並存而其一出錯(含尚未輪到者): error恰一次, 其餘來源被銷毀, 監聽器回到原數, 無未處理之例外
    it('should fail once and release the other sources when one of several sources fails', async function() {
        for (let bad of [0, 1, 2]) {
            let un = await collectUnhandled(async () => {
                let ss = [0, 1, 2].map(() => new Readable({ read() {} }))
                let before = ss.map(counts)
                let s = json.createStringifyStream({ a: ss[0], b: [ss[1]], c: { d: { e: ss[2] } } })
                let pr = watch(s)
                await tick()
                ss[bad].destroy(new Error('boom' + bad))
                let r = await pr
                assert.deepEqual([r.errors.map((e) => e.message), r.ended, r.closed, r.timeout], [['boom' + bad], false, true, false])
                await tick()
                assert.deepEqual(ss.map((v) => v.destroyed), [true, true, true])
                assert.deepEqual(ss.map(counts), before)
            })
            assert.deepEqual(un, [], `bad=${bad}`)
        }
    })

    //R8-5: 其他原因之失敗(循環參照、toJSON拋錯、存取器拋錯、Promise拒絕、BigInt)亦釋放未讀之來源; 流動中(他人正在讀)之來源不銷毀
    it('should release unread sources when serialization fails for another reason', async function() {
        let circ = {}
        circ.self = circ
        let thrower = (msg) => () => {
            throw new Error(msg)
        }
        let fails = [
            [() => circ, /circular/],
            [() => ({ toJSON: thrower('tj') }), /^tj$/],
            [() => Object.defineProperty({}, 'x', { enumerable: true, get: thrower('gt') }), /^gt$/],
            [() => Promise.reject(new Error('pr')), /^pr$/], //於使用時才建立, 否則先於前幾輪成為未處理之拒絕
            [() => 1n, /bigint/i],
        ]
        for (let [mk, rx] of fails) {
            let un = await collectUnhandled(async () => {
                let src = new Readable({ read() {} })
                let before = counts(src)
                let flow = new Readable({ read() {} })
                flow.resume()
                await tick()
                await assert.rejects(() => json.stringifyByStream({ a: 1, v: mk(), src, flow }), { message: rx })
                await tick()
                assert.deepEqual([src.destroyed, counts(src), flow.destroyed], [true, before, false], String(rx))
            })
            assert.deepEqual(un, [], String(rx))
        }
    })

    //R8-6: 建構即失敗(根之toJSON拋錯)時同步拋出, 不留下已登記之來源
    it('should release sources when the constructor throws', async function() {
        let src = new Readable({ read() {} })
        let v = { src }
        v.toJSON = () => {
            throw new Error('root')
        }
        assert.throws(() => json.createStringifyStream(v), /^Error: root$/)
        assert.equal(src.destroyed, false) //有toJSON者不讀其成員, 不屬輸出之資料
        let src2 = new Readable({ read() {} })
        let bad = await bads[2][1]()
        let v2 = { toJSON: () => bad, src2 }
        assert.throws(() => json.createStringifyStream(v2), /destroyed before it ended/)
        assert.equal(src2.destroyed, false)
        assert.equal(counts(src2), '0,0,0,0,0')
    })

    //R8-7: 成功結束後來源之監聽器回到原數(字串模式, 物件模式, 空來源, 分次送達者, autoDestroy為false者)
    it('should remove all listeners from sources after success', async function() {
        let slow = () => {
            let n = 0
            return new Readable({
                read() {
                    setTimeout(() => this.push(n++ < 3 ? 'x' : null), 1)
                },
            })
        }
        let table = [
            [() => mkSource(['ab', 'c']), '"abc"'],
            [() => mkSource([1, { b: 2 }], undefined, { objectMode: true }), '[1,{"b":2}]'],
            [() => mkSource([]), '""'],
            [() => mkSource([], undefined, { objectMode: true }), '[]'],
            [slow, '"xxx"'],
            [() => mkSource(['q'], undefined, { autoDestroy: false }), '"q"'],
        ]
        for (let [mk, want] of table) {
            let s = mk()
            let user = () => {}
            s.on('error', user) //使用端自己之監聽器須保留
            let before = counts(s)
            assert.equal(await json.stringifyByStream({ s, z: 1 }), `{"s":${want},"z":1}`)
            await tick()
            assert.equal(counts(s), before, want)
            assert.deepEqual(s.listeners('error'), [user])
        }
        //結束後之輸出串流不再持有來源與資料(成功, 失敗, 銷毀)
        for (let end of [(src) => src.push(null), (src) => src.destroy(new Error('x')), (src, out) => out.destroy()]) {
            let src = new Readable({ read() {} })
            let out = json.createStringifyStream({ src })
            let pr = watch(out)
            while (src.listenerCount('readable') === 0) await tick() //至輪到該來源而等待
            assert.deepEqual([out.sources.size, out.stack.length], [1, 2])
            end(src, out)
            assert.equal((await pr).timeout, false)
            assert.deepEqual([out.sources.size, out.stack.length], [0, 0])
        }
        //全部資料已送入緩衝而使用端尚未讀取時, 即已移除來源之監聽器
        let src = mkSource(['a'])
        let before = counts(src)
        let out = json.createStringifyStream({ src })
        out.on('readable', () => {})
        while (!out._readableState.ended) await tick()
        assert.deepEqual([out.readableEnded, out.destroyed, counts(src), out.sources.size], [false, false, before, 0])
        out.destroy()
    })

    //R8-8: 輸出串流銷毀後: 不再取用資料(toJSON, 存取器不再被呼叫), 不再發data, end, error, 其後才拒絕之Promise(含尚未輪到者)不成為未處理之拒絕, 來源被釋放
    it('should do nothing more after the output stream is destroyed', async function() {
        let calls = []
        let rej = []
        let src = new Readable({ read() {} })
        let before = counts(src)
        let mkP = () => new Promise((resolve, reject) => rej.push(reject))
        let un = await collectUnhandled(async () => {
            let s = json.createStringifyStream({
                p: mkP(),
                q: { deep: [mkP()] },
                get g() {
                    calls.push('getter')
                    return 1
                },
                t: {
                    toJSON() {
                        calls.push('toJSON')
                        return 1
                    },
                },
                src,
            })
            let evs = []
            for (let ev of ['end', 'error', 'close']) s.on(ev, () => evs.push(ev))
            s.on('data', () => {})
            await tick(5)
            s.destroy()
            rej.forEach((f) => f(new Error('late')))
            await tick(30)
            assert.deepEqual(evs, ['close'])
        })
        assert.equal(rej.length, 2)
        assert.deepEqual(un, [])
        assert.deepEqual(calls, [])
        assert.deepEqual([src.destroyed, counts(src)], [true, before])
    })

    //R8-9: 於toJSON、存取器、data處理函數內銷毀輸出者, 其後之成員亦不再取用
    it('should stop reading members when destroyed from inside toJSON, a getter or a data handler', async function() {
        for (let where of ['toJSON', 'getter', 'data']) {
            let calls = []
            let s = null
            let stop = (w) => {
                if (w === where) s.destroy()
            }
            let v = [{ a: 1 }, {
                get x() {
                    calls.push('x')
                    stop('getter')
                    return {
                        toJSON() {
                            calls.push('x.toJSON')
                            stop('toJSON')
                            return {
                                get inner() {
                                    calls.push('inner')
                                    return 1
                                }
                            }
                        },
                    }
                },
                get y() {
                    calls.push('y')
                    return 1
                },
            }]
            s = json.createStringifyStream(v)
            let evs = []
            for (let ev of ['end', 'error', 'close']) s.on(ev, () => evs.push(ev))
            s.on('data', () => stop('data'))
            await tick(30)
            assert.deepEqual(evs, ['close'], where)
            assert.deepEqual(calls, { toJSON: ['x', 'x.toJSON'], getter: ['x'], data: [] }[where], where)
        }
        //toJSON內銷毀輸出者: 其回傳值內之來源不登記
        let src = new Readable({ read() {} })
        let out = json.createStringifyStream([1, {
            toJSON() {
                out.destroy()
                return { src }
            }
        }])
        assert.deepEqual([(await watch(out)).closed, counts(src), src.destroyed], [true, '0,0,0,0,0', false])
    })

    //R8-16: 全部資料皆已緩衝時, 於任一塊之data處理函數內銷毀, 其後只發close而不再發data或end; 銷毀後亦不發readable
    it('should emit nothing but close when destroyed while all data are buffered', async function() {
        let mk = () => json.createStringifyStream({ a: [1, 'x'], b: null })
        let total = 0
        await new Promise((resolve) => mk().on('data', () => total++).on('end', resolve))
        assert.ok(total > 5)
        for (let k = 1; k <= total; k++) {
            let s = mk()
            let evs = []
            for (let ev of ['end', 'error', 'close']) s.on(ev, () => evs.push(ev))
            s.on('readable', () => {})
            while (!s._readableState.ended) await tick() //只緩衝而不讀, 至全部資料皆已緩衝
            assert.ok(s.readableLength > 0)
            s.removeAllListeners('readable')
            await tick()
            let n = 0
            s.on('data', () => {
                n++
                evs.push('data')
                if (n === k) s.destroy()
            })
            let closed = new Promise((resolve) => s.on('close', resolve))
            s.resume()
            await closed
            await tick()
            assert.deepEqual(evs, [...Array.from({ length: k }, () => 'data'), 'close'], `k=${k}`)
        }
        let s = json.createStringifyStream([1])
        let evs = []
        for (let ev of ['readable', 'end', 'close']) s.on(ev, () => evs.push(ev))
        s.destroy()
        await tick(5)
        assert.deepEqual(evs, ['close'])
        assert.deepEqual([s.emit('data', 'x'), s.emit('end'), s.emit('close')], [false, false, true]) //未發出者回傳false, 同EventEmitter
        assert.deepEqual(evs, ['close', 'close'])
    })

    //R8-10: 隨機時點銷毀(讀取前, 讀取中, 最後一塊之後): 銷毀後沒有任何取用與事件, 來源監聽器回到原數, 無未處理之拒絕
    it('should stay silent when destroyed at random moments', async function() {
        let r = mkRng(20261230)
        let nDone = 0
        let nMid = 0
        let un = await collectUnhandled(async () => {
            //各案並行; 隨機參數皆於首個await之前取得, 故與案號之對應固定
            await Promise.all(Array.from({ length: 300 }, async (_, i) => {
                let destroyed = false
                let after = []
                let note = (w) => {
                    if (destroyed) after.push(w)
                }
                let srcs = []
                let mkSrc = () => {
                    let s = mkSource(['a', 'b'], ri(r, 3) === 0 ? (s) => s.destroy(new Error('src')) : undefined)
                    srcs.push(s)
                    return s
                }
                let v = {
                    a: [1, 2, 3],
                    t: {
                        toJSON() {
                            note('toJSON')
                            return 't'
                        }
                    },
                    s: mkSrc(),
                    get g() {
                        note('getter')
                        return 2
                    },
                    p: new Promise((resolve, reject) => setTimeout(ri(r, 2) ? resolve : () => reject(new Error('p')), ri(r, 3))),
                    u: [mkSrc(), { z: 1 }],
                }
                let s = json.createStringifyStream(v)
                let ended = false
                s.on('error', () => note('error'))
                s.on('end', () => {
                    ended = true
                    note('end')
                })
                let steps = ri(r, 60) - 1
                if (steps >= 0) s.on('data', () => note('data'))
                for (let k = 0; k < steps; k++) await new Promise((resolve) => setImmediate(resolve))
                if (ended) nDone++
                else if (steps > 0 && !s.destroyed) nMid++
                destroyed = true
                s.destroy()
                await tick(20)
                assert.deepEqual(after, [], `case ${i} steps=${steps}`)
                assert.deepEqual(srcs.map(counts), srcs.map(() => '0,0,0,0,0'), `case ${i} listeners`)
            }))
        })
        assert.deepEqual(un, [])
        assert.ok(nDone > 5 && nMid > 30, `nDone=${nDone} nMid=${nMid}`) //語料須含[已結束]與[讀取中]兩類
    })

    //R8-11: 以假值拋錯或拒絕(undefined, null, 0)亦須失敗而非懸置, 以固定訊息之Error回報
    it('should still fail with an Error when the thrown or rejected value is falsy', async function() {
        for (let x of [undefined, null, 0, '']) {
            let bad = {
                toJSON() {
                    throw x
                }
            }
            for (let v of [{ a: Promise.reject(x) }, { a: bad }]) {
                let got = await Promise.race([json.stringifyByStream(v).then(() => 'resolved', (e) => e), tick(1000).then(() => 'PENDING')])
                assert.ok(got instanceof Error, `${String(x)} ${String(got)}`)
                assert.equal(got.message, 'invalid data: must be serializable to JSON')
            }
        }
    })

    //R8-12: 序列化前之走訪只用於登記來源, 不觸發存取器, 不進入有toJSON或then者, 不影響凍結物件與已撤銷之Proxy(後者於序列化時失敗)
    it('should not trigger accessors or enter objects it will not serialize while registering sources', async function() {
        let n = 0
        let inner = new Readable({ read() {} })
        let query = { client: { inner }, then: (resolve) => resolve(5) } //如資料庫查詢建構器: 以then取得結果, 內部之串流不屬資料
        let model = { conn: { inner }, toJSON: () => 'm' }
        let v = Object.freeze({
            get g() {
                n++
                return 1
            },
            query,
            model
        })
        assert.equal(await json.stringifyByStream(v), '{"g":1,"query":5,"model":"m"}')
        assert.equal(n, 1)
        assert.deepEqual([inner.destroyed, counts(inner)], [false, '0,0,0,0,0'])
        await assert.rejects(() => json.stringifyByStream({ query: { ...query }, x: 1n }))
        await tick()
        assert.equal(inner.destroyed, false) //失敗時亦不銷毀不屬資料之串流
        let { proxy, revoke } = Proxy.revocable({}, {})
        revoke()
        await assert.rejects(() => json.stringifyByStream({ a: 1, proxy }), TypeError)
        //不可列舉之成員不屬資料, 其內之串流於失敗時不銷毀
        let hidden = Object.defineProperties({}, { x: { value: inner }, undefined: { value: inner } })
        await assert.rejects(() => json.stringifyByStream({ hidden, z: 1n }))
        await tick()
        assert.deepEqual([inner.destroyed, counts(inner)], [false, '0,0,0,0,0'])
        //陣列上另掛之具名成員亦不屬資料
        let arr = Object.assign([1], { extra: inner })
        await assert.rejects(() => json.stringifyByStream({ arr, z: 1n }))
        await tick()
        assert.deepEqual([inner.destroyed, counts(inner)], [false, '0,0,0,0,0'])
        //toJSON、then不為函數者為一般成員, has陷阱恆為true之Proxy亦為一般物件: 其內之來源仍須登記, 尚未輪到即出錯者不成為未處理之例外
        for (let wrap of [(s) => ({ toJSON: 1, s }), (s) => ({ then: 'x', s }), (s) => new Proxy({ s }, { has: () => true })]) {
            let un = await collectUnhandled(async () => {
                let wait = new Readable({ read() {} })
                let later = new Readable({ read() {} })
                let pr = watch(json.createStringifyStream({ wait, o: wrap(later) }))
                await tick()
                later.destroy(new Error('later'))
                let r = await pr
                assert.deepEqual([r.errors.map((e) => e.message), r.closed, r.timeout], [['later'], true, false])
            })
            assert.deepEqual(un, [])
        }
        //同一物件由多個存取器取得時只走訪一次(另於各次序列化取鍵一次)
        let nKeys = 0
        let shared = new Proxy({ k: 1 }, {
            ownKeys: (t) => {
                nKeys++
                return Reflect.ownKeys(t)
            }
        })
        let many = {}
        for (let i = 0; i < 10; i++) Object.defineProperty(many, 'g' + i, { enumerable: true, get: () => shared })
        await json.stringifyByStream(many)
        assert.equal(nKeys, 11)
    })

    //R8-14: 由存取器或回傳自身之toJSON取得之物件, 其內尚未輪到之來源出錯時亦只發一次error, 不成為未處理之例外
    it('should also watch sources inside objects returned by accessors and by toJSON', async function() {
        for (let kind of ['getter', 'toJSON self']) {
            let un = await collectUnhandled(async () => {
                let wait = new Readable({ read() {} })
                let later = new Readable({ read() {} })
                let inner = { wait, later: [later] }
                let v = kind === 'getter' ? Object.defineProperty({}, 'g', { enumerable: true, get: () => inner }) : { g: { toJSON: () => ({ ...inner }) } }
                let pr = watch(json.createStringifyStream(v))
                await tick(10) //此時停在wait
                later.destroy(new Error('later'))
                let r = await pr
                assert.deepEqual([r.errors.map((e) => e.message), r.ended, r.closed, r.timeout], [['later'], false, true, false], kind)
                await tick()
                assert.deepEqual([wait.destroyed, counts(wait), counts(later)], [true, '0,0,0,0,0', '0,0,0,0,0'], kind)
            })
            assert.deepEqual(un, [], kind)
        }
    })

    //R8-17: 來源自己之destroy拋錯時, 仍以原本之原因失敗一次, 其他來源照樣釋放
    it('should keep the original reason and release the other sources when a source throws in destroy', async function() {
        let un = await collectUnhandled(async () => {
            let ss = [0, 1, 2].map(() => new Readable({ read() {} }))
            ss[1].destroy = () => {
                throw new Error('bad destroy')
            }
            let pr = watch(json.createStringifyStream({ list: ss, x: 1 }))
            await tick()
            ss[0].destroy(new Error('origin'))
            let r = await pr
            assert.deepEqual([r.errors.map((e) => e.message), r.ended, r.closed, r.timeout], [['origin'], false, true, false])
            await tick()
            assert.equal(ss[2].destroyed, true)
            assert.deepEqual(ss.map(counts), ss.map(() => '0,0,0,0,0'))
        })
        assert.deepEqual(un, [])
        //正等待之來源之destroy拋錯時, 等待所加之監聽器亦移除
        let wait = new Readable({ read() {} })
        wait.destroy = () => {
            throw new Error('bad destroy')
        }
        let out = json.createStringifyStream([wait])
        let pr = watch(out)
        while (wait.listenerCount('readable') === 0) await tick()
        out.destroy()
        await pr
        assert.equal(counts(wait), '0,0,0,0,0')
    })

    //R8-18: 來源暫無資料時以事件等待, 不反覆讀取; 物件模式之元素以其序號為toJSON之鍵(同陣列)
    it('should wait for sources by events instead of reading again and again', async function() {
        for (let objectMode of [false, true]) {
            let src = new Readable({ objectMode, read() {} })
            let read = src.read
            let n = 0
            src.read = function(...args) {
                n++
                return read.apply(this, args)
            }
            let pr = json.stringifyByStream({ src })
            await tick(50)
            assert.ok(n > 0 && n < 5, `n=${n}`)
            src.push('x')
            src.push(null)
            assert.equal(await pr, objectMode ? '{"src":["x"]}' : '{"src":"x"}')
        }
        let keyed = () => ({ toJSON: (k) => k })
        assert.equal(await json.stringifyByStream(mkSource([keyed(), keyed()], undefined, { objectMode: true })), JSON.stringify([keyed(), keyed()]))
    })

    //R8-20: 使用端未讀取時不預先取用全部資料(背壓): 緩衝已滿即停, 恢復讀取後完整送出
    it('should not take data ahead when nothing is consumed', async function() {
        let n = 0
        let mk = (note) => Array.from({ length: 200 }, (_, i) => ({
            toJSON() {
                note()
                return i + 'x'.repeat(100000)
            }
        }))
        let out = json.createStringifyStream(mk(() => n++))
        out.read(0)
        for (let i = 0; i < 300; i++) await new Promise((resolve) => setImmediate(resolve))
        assert.ok(n > 0 && n < 5, `n=${n}`)
        let r = await watch(out, { ms: 10000 })
        assert.equal(n, 200)
        assert.ok(r.text === JSON.stringify(mk(() => {})))
    })

    //R8-19: replacer回傳之來源(含其內尚未輪到者)與以存取器提供toJSON之來源亦須登記: 出錯時只失敗一次, 不成為未處理之例外
    it('should also watch sources returned by a replacer', async function() {
        for (let kind of ['source', 'inside', 'accessor']) {
            let un = await collectUnhandled(async () => {
                let wait = new Readable({ read() {} })
                let later = new Readable({ read() {} })
                let bad = kind === 'inside' ? later : wait
                let give = kind === 'inside' ? { wait, later } : wait
                if (kind === 'accessor') Object.defineProperty(wait, 'toJSON', { get: () => undefined })
                let rep = kind === 'accessor' ? undefined : (k, v) => (k === 'a' ? give : v)
                let pr = watch(new JsonStreamStringify({ a: kind === 'accessor' ? wait : 1 }, rep))
                await tick(10)
                bad.destroy(new Error('bad'))
                let r = await pr
                assert.deepEqual([r.errors.map((e) => e.message), r.ended, r.closed, r.timeout], [['bad'], false, true, false], kind)
                await tick()
                assert.deepEqual([counts(wait), counts(later)], ['0,0,0,0,0', '0,0,0,0,0'], kind)
            })
            assert.deepEqual(un, [], kind)
        }
        //replacer內銷毀輸出者: 不再取用其回傳值, 亦不再登記其內之來源
        let src = new Readable({ read() {} })
        let nRead = 0
        let out = new JsonStreamStringify({ a: 1, b: 2 }, (k, v) => {
            if (k !== 'a') return v
            out.destroy()
            return Object.defineProperty({ src }, 'toJSON', { get: () => nRead++ })
        })
        assert.deepEqual([(await watch(out)).closed, nRead, counts(src), src.destroyed], [true, 0, '0,0,0,0,0', false])
    })

    //R8-15: 具串流方法而無_readableState者(舊式串流)不能讀取, 須失敗一次而非懸置或拋出未處理之例外
    it('should fail once for stream-like objects without a readable state', async function() {
        let f = () => {}
        let src = mkSource(['x']) //同一資料內之其他來源, 其上之監聽器仍須移除
        let un = await collectUnhandled(async () => {
            let r = await watch(json.createStringifyStream({ src, old: { read: f, pause: f, resume: f, pipe: f, on: f, once: f, removeListener: f, destroy: f } }))
            assert.deepEqual([r.errors.length, r.ended, r.closed, r.timeout], [1, false, true, false])
            await tick()
            assert.equal(counts(src), '0,0,0,0,0')
            assert.ok(r.errors[0] instanceof TypeError)
        })
        assert.deepEqual(un, [])
    })

    //R8-13: 瀏覽器端之串流沒有destroy, 以destroyStream補上: 失敗與銷毀之結果須與Node內建者相同(Node內沿用內建之destroy)
    it('should behave the same with the fallback destroy used in browsers', async function() {
        assert.ok(JsonStreamStringify.prototype.destroy === Readable.prototype.destroy)
        let mk = (v) => {
            let s = json.createStringifyStream(v)
            s.destroy = destroyStream
            return s
        }
        for (let once of [false, true]) {
            let r = await watch(mk({ a: 1, s: mkSource(['x'], (s) => setImmediate(() => s.destroy(new Error('boom')))) }), { once })
            assert.deepEqual([r.errors.map((e) => e.message), r.ended, r.closed, r.dataAfterError, r.timeout], [['boom'], false, true, 0, false])
        }
        let r = await watch(mk({ a: [1, 'x'], s: mkSource(['q']) }))
        assert.deepEqual([r.text, r.errors, r.ended, r.closed], ['{"a":[1,"x"],"s":"q"}', [], true, true])
        //重複銷毀: 只發一次close, 銷毀後不發出緩衝內之資料
        let s = mk({ a: 1, b: 2 })
        let evs = []
        for (let ev of ['data', 'end', 'error', 'close']) s.on(ev, () => evs.push(ev))
        s.pause()
        s.read(0)
        await tick()
        assert.ok(s.readableLength > 0)
        assert.ok(s.destroy() === s)
        assert.ok(s.destroy(new Error('again')) === s)
        s.resume()
        await tick(20)
        assert.deepEqual([evs, s.destroyed], [['close'], true])
    })

})
