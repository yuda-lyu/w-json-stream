import assert from 'assert'
import intoStream from '../src/intoStream.mjs'
import json from '../src/WJsonStream.mjs'
import { mkRng, ri, genString } from './tools/fuzzJson.mjs'
import { diffParse, viaCreateParseStream } from './tools/parity.mjs'


//規則帳本R1: parseByStream之分塊不得切開UTF-16代理對(切開之半個代理對轉為UTF-8時成為U+FFFD, 字元損壞而仍resolve)
describe(`unit-parse-chunk-boundary`, function() {

    let emoji = String.fromCodePoint(0x1f600)

    //R1-1: 20000個補充平面字元之字串經parseByStream解回須與原字串逐位相同(原版解回含4個U+FFFD)
    it(`should restore exactly when parseByStream of string with N supplementary chars`, async function() {
        for (let n of [1, 100, 8191, 8192, 8193, 16383, 16384, 20000, 40000]) {
            let s = emoji.repeat(n)
            let r = await json.parseByStream(JSON.stringify(s))
            assert.ok(r === s, `emoji x${n}: not equal, U+FFFD count=${typeof r === 'string' ? (r.match(/\u{fffd}/gu) || []).length : -1}`)
        }
    })

    //R1-2: 代理對恰好跨越第1個分塊邊界(UTF-16碼元索引16383與16384)之各種位置皆須還原, 掃過邊界前後各數個位移
    it(`should restore exactly when the surrogate pair straddles the first chunk boundary at every offset`, async function() {
        let straddle = 0
        for (let k = 16340; k <= 16400; k++) {
            let s = 'a'.repeat(k) + emoji + 'b'
            let text = JSON.stringify(s)
            //文字內高代理之索引為1+k, 恰為16383時分塊邊界(16384)落在代理對中間
            if (1 + k === 16383) straddle++
            let r = await json.parseByStream(text)
            assert.ok(r === s, `k=${k}: not equal`)
        }
        assert.strictEqual(straddle, 1, 'sweep must contain the exact straddling case') //掃描須含恰好跨界之案
    })

    //R1-3: 第2、3個分塊邊界亦不得切開代理對(邊界因前一塊少取一碼而位移, 以密集補充平面字元覆蓋多個邊界)
    it(`should restore exactly when long strings with dense supplementary chars span many chunks`, async function() {
        let r = mkRng(20261206)
        for (let i = 0; i < 40; i++) {
            let len = 20000 + ri(r, 60000)
            let parts = []
            let total = 0
            while (total < len) {
                let seg = r() < 0.5 ? emoji.repeat(1 + ri(r, 30)) : 'x'.repeat(1 + ri(r, 30))
                parts.push(seg)
                total += seg.length
            }
            let s = parts.join('')
            let got = await json.parseByStream(JSON.stringify({ k: s, arr: [s.slice(0, 5000), s.slice(-5000)] }))
            assert.ok(got.k === s && got.arr[0] === s.slice(0, 5000) && got.arr[1] === s.slice(-5000), `case ${i}: not equal`)
        }
    })

    //R1-4: 隨機字串(含各種補充平面字元、控制字元、孤立代理)之parseByStream須與JSON.parse逐位相同(含長度跨多個分塊者)
    it(`should equal JSON.parse when parseByStream of random long strings including lone surrogates`, async function() {
        let r = mkRng(7)
        let nDiff = 0
        for (let i = 0; i < 300; i++) {
            let n = r() < 0.3 ? 20000 + ri(r, 20000) : ri(r, 40)
            let s = genString(r, n, r() < 0.5)
            let d = await diffParse(json.parseByStream, JSON.stringify(s))
            if (d) {
                nDiff++
                assert.fail(`case ${i} len=${s.length}: ${d}`)
            }
        }
        assert.strictEqual(nDiff, 0)
    })

    //R1-5: 對拍自驗(鑑別力): 重現原版缺陷之突變(以16384碼元切塊並各自轉為UTF-8位元組)須被同一組長字串語料抓到, 否則此組語料無法代表H3
    it(`should detect the planted old chunking defect over the same corpus (discrimination)`, async function() {
        function oldChunking(text) {
            let bufs = []
            for (let i = 0; i < text.length; i += 16384) {
                bufs.push(Buffer.from(text.slice(i, i + 16384)))
            }
            return JSON.parse(Buffer.concat(bufs).toString('utf8'))
        }
        let r = mkRng(7)
        let detected = 0
        for (let i = 0; i < 40; i++) {
            let s = emoji.repeat(8000 + ri(r, 12000)) + genString(r, 50, false)
            let want = JSON.parse(JSON.stringify(s))
            if (oldChunking(JSON.stringify(s)) !== want) detected++
        }
        assert.ok(detected > 0, 'planted defect not detected')
    })

    //R1-6: intoStream之字串分塊: 每塊均為完整碼點之合法UTF-8, 合併後等於輸入, 且確實分成多塊(使邊界調整有被執行)
    it(`should emit valid UTF-8 chunks and the same content when intoStream of long string`, async function() {
        let s = 'a' + emoji.repeat(30000) //首字為1碼元, 使每個偶數邊界皆落在代理對中間
        let chunks = await new Promise((resolve, reject) => {
            let cs = []
            let st = intoStream(s)
            st.on('data', (c) => cs.push(Buffer.from(c)))
            st.on('end', () => resolve(cs))
            st.on('error', reject)
        })
        assert.ok(chunks.length > 1, 'must be split into multiple chunks')
        let dec = new TextDecoder('utf-8', { fatal: true })
        let out = ''
        for (let c of chunks) {
            out += dec.decode(c) //fatal: 任一塊含被切開之字元即拋錯
        }
        assert.ok(out === s)
    })

    //R1-8: createParseStream收到之字串片段於任一位置切開(含切在代理對中間), 解出之資料須與未切開時相同(各片段獨立轉UTF-8會使被切開之代理對成為U+FFFD)
    it(`should not corrupt surrogate pairs when createParseStream gets string chunks split at any index`, async function() {
        let text = JSON.stringify({ k: 'a' + emoji + 'b' + emoji, arr: [emoji, 'x' + emoji + emoji] })
        let whole = (await viaCreateParseStream(json, [text])).filter((e) => e.type === 'data').map((e) => e.value)
        assert.strictEqual(whole.length, 2)
        for (let i = 1; i < text.length; i++) {
            let ev = await viaCreateParseStream(json, [text.slice(0, i), text.slice(i)])
            assert.strictEqual(ev.filter((e) => e.type === 'error').length, 0, `split ${i}`)
            assert.deepStrictEqual(ev.filter((e) => e.type === 'data').map((e) => e.value), whole, `split ${i}`)
        }
        //三段式: 兩個切點(含切在連續兩個代理對各自中間)
        for (let i = 1; i < text.length; i += 3) {
            for (let j = i + 1; j < text.length; j += 4) {
                let ev = await viaCreateParseStream(json, [text.slice(0, i), text.slice(i, j), text.slice(j)])
                assert.deepStrictEqual(ev.filter((e) => e.type === 'data').map((e) => e.value), whole, `split ${i},${j}`)
            }
        }
    })

    //R1-9: createParseStream收到Buffer片段於任一位元組切開, 解出之資料須與未切開時相同(jsonparse自行處理跨片段之多位元組字元); 字串片段結尾之高代理後接Buffer片段時無法成對, 轉為U+FFFD且不拋錯
    it(`should keep parsing when createParseStream gets buffer chunks split at any byte or a lone high surrogate before a buffer`, async function() {
        let text = JSON.stringify({ k: 'a' + emoji + 'b' + String.fromCodePoint(0x4e2d) })
        let buf = Buffer.from(text)
        let whole = (await viaCreateParseStream(json, [buf])).filter((e) => e.type === 'data').map((e) => e.value)
        assert.strictEqual(whole.length, 1)
        for (let i = 1; i < buf.length; i++) {
            let ev = await viaCreateParseStream(json, [buf.subarray(0, i), buf.subarray(i)])
            assert.deepStrictEqual(ev.filter((e) => e.type === 'data').map((e) => e.value), whole, `split ${i}`)
            assert.strictEqual(ev.filter((e) => e.type === 'error').length, 0)
        }
        let ev = await viaCreateParseStream(json, ['{"k":"a' + emoji[0], Buffer.from('b"}')])
        assert.deepStrictEqual(ev.filter((e) => e.type === 'data').map((e) => e.value), [{ key: 'k', value: 'a' + String.fromCharCode(0xfffd) + 'b' }])
        //結尾為孤立高代理(JSON尚未完整): 只有一個error事件, 不拋錯
        ev = await viaCreateParseStream(json, ['{"k":"a' + emoji[0]])
        assert.strictEqual(ev.filter((e) => e.type === 'error').length, 1)
        //完整JSON之後多一個孤立高代理(結尾暫存之高代理須單獨寫出而被視為多餘內容): 與JSON.parse一致為無效, 只有一個error事件
        ev = await viaCreateParseStream(json, ['{"k":1}' + emoji[0]])
        assert.strictEqual(ev.filter((e) => e.type === 'error').length, 1)
        assert.strictEqual(ev.filter((e) => e.type === 'data').length, 1)
        //空字串片段不影響結果(空字串之最後一碼不存在)
        ev = await viaCreateParseStream(json, ['', '{"k":', '', '"v"', '}', ''])
        assert.deepStrictEqual(ev.filter((e) => e.type === 'data').map((e) => e.value), [{ key: 'k', value: 'v' }])
        assert.strictEqual(ev.filter((e) => e.type === 'error').length, 0)
    })

    //R1-10: 代理對之碼元邊界(U+10000為D800加DC00, U+10FFFF為DBFF加DFFF)落在字串片段之結尾或被切開於兩片段之間, 逐碼元片段亦同: 皆須還原為原字元; 非代理碼元(D7FF、E000)不受影響
    it(`should restore pairs at the code unit limits when createParseStream gets string chunks`, async function() {
        let lo = String.fromCodePoint(0x10000) //D800 DC00
        let hi = String.fromCodePoint(0x10ffff) //DBFF DFFF
        let edge = String.fromCharCode(0xd7ff) + String.fromCharCode(0xe000) //非代理之相鄰碼元
        let s = 'a' + lo + 'b' + hi + 'c' + edge + lo + hi
        let text = JSON.stringify({ s })
        let expectValue = [{ key: 's', value: s }]
        let get = (ev) => ev.filter((e) => e.type === 'data').map((e) => e.value)
        //逐碼元片段(每片段1個碼元, 含單獨一個高代理之片段)
        let ev = await viaCreateParseStream(json, text.split(''))
        assert.deepStrictEqual(get(ev), expectValue)
        assert.strictEqual(ev.filter((e) => e.type === 'error').length, 0)
        //片段結尾恰為代理對(含高代理與低代理皆為邊界值)
        for (let pair of [lo, hi]) {
            let i = text.indexOf(pair)
            ev = await viaCreateParseStream(json, [text.slice(0, i + 2), text.slice(i + 2)]) //結尾為完整代理對
            assert.deepStrictEqual(get(ev), expectValue)
            ev = await viaCreateParseStream(json, [text.slice(0, i + 1), text.slice(i + 1)]) //結尾為高代理
            assert.deepStrictEqual(get(ev), expectValue)
        }
        //以兩次寫入各給高代理與低代理(分別為邊界值)
        for (let [h, l] of [[0xd800, 0xdc00], [0xdbff, 0xdfff], [0xd800, 0xdfff], [0xdbff, 0xdc00]]) {
            ev = await viaCreateParseStream(json, ['"x' + String.fromCharCode(h), String.fromCharCode(l) + 'y"'])
            assert.strictEqual(ev.filter((e) => e.type === 'error').length, 0)
            ev = await viaCreateParseStream(json, ['{"s":"x' + String.fromCharCode(h), String.fromCharCode(l) + 'y"}'])
            assert.deepStrictEqual(get(ev), [{ key: 's', value: 'x' + String.fromCharCode(h, l) + 'y' }])
        }
        //D7FF與E000緊鄰低代理或高代理時不成對: 結尾為D7FF之片段與其後之低代理各自獨立(低代理轉為U+FFFD)
        ev = await viaCreateParseStream(json, ['{"s":"x' + String.fromCharCode(0xd7ff), String.fromCharCode(0xdc00) + '"}'])
        assert.deepStrictEqual(get(ev), [{ key: 's', value: 'x' + String.fromCharCode(0xd7ff, 0xfffd) }])
    })

    //R1-11: 位元組片段可於任意位元組切開(含一個字元被切成三段以上): 以每段1至4位元組之全部切法窮舉, 事件(資料、錯誤與其位置)皆與未切開時相同
    it(`should give the same events in every way of cutting bytes when createParseStream`, function() {
        let run = (chunks) => {
            let s = json.createParseStream([true])
            let evs = []
            for (let ev of ['data', 'error', 'end']) s.on(ev, (v) => evs.push([ev, v instanceof Error ? v.message : v]))
            for (let c of chunks) s.write(c)
            s.end()
            return JSON.stringify(evs)
        }
        //長度n之全部切法(每段1至4)
        let memo = [[[]]]
        let cuts = (n) => {
            memo[n] = memo[n] || [1, 2, 3, 4].filter((k) => k <= n).flatMap((k) => cuts(n - k).map((c) => [k, ...c]))
            return memo[n]
        }
        let [c2, c3, c4] = [0xe9, 0x4e2d, 0x1f600].map((c) => String.fromCodePoint(c))
        let q = 0x22
        let bad = (s) => `["error","Invalid JSON (${s})"]`
        let table = [ //[位元組, 期望之事件]
            ...[c2, c3, c4, c2 + c3 + c4, 'a' + c4 + 'b'].map((s) => [Buffer.from(`["${s}"]`), `["data","${s}"]`]),
            ...[[c2, 6], [c3, 7], [c4, 8]].map(([s, i]) => [Buffer.from(`["${s}" 7]`), `["data","${s}"],` + bad(`Unexpected token at position ${i}`)]),
            [Buffer.from(`["${c3}${c4}",x]`), `["data","${c3}${c4}"],` + bad('Unexpected character at position 11')],
            [Buffer.from(`[${c3}]`), bad('Unexpected character at position 1')], //字串之外
            ...[c2, c3, c4].map((s) => [Buffer.from(`["x${s}`).subarray(0, -1), bad('Unexpected end of JSON input')]), //輸入止於字元中間
            [Buffer.from([0x5b, q, 0x61, 0xc3, 0xa9, 0xff, q]), bad('Invalid UTF-8 character at position 5')],
            [Buffer.from([0x5b, 0x31, 0x20, q, 0xf0, q, 0x61, 0x62, q, 0x5d]), '["data",1],' + bad('Unexpected token at position 8')], //首位元組之後不為後續位元組者, 同樣取足其長度
        ]
        let n = 0
        for (let [buf, want] of table) {
            assert.strictEqual(run([buf]), `[${want},["end",null]]`)
            //較長者之首尾各2位元組(皆為ASCII)不切, 只窮舉其間者: 每種切法建立一個解析器(各配置64KB), 數量過多時Node 26於Buffer之copy偶發自行中止
            let edge = buf.length > 9 ? [2] : []
            for (let cut of cuts(buf.length - 4 * edge.length).map((c) => [...edge, ...c, ...edge])) {
                let i = 0
                let got = run(cut.map((k) => {
                    i += k
                    return buf.subarray(i - k, i)
                }))
                n++
                assert.strictEqual(got, `[${want},["end",null]]`, `${buf.toString('hex')} cut ${cut}`)
            }
        }
        assert.ok(n > 1000, `n=${n}`)
    })

    //R1-12: 暫存之位元組為副本: 使用端寫入後改寫或重複使用其緩衝區不影響結果
    it(`should not be affected when the caller reuses its buffer after write`, async function() {
        let s = '"a' + emoji + String.fromCodePoint(0x4e2d) + emoji + '"'
        let b = Buffer.alloc(1)
        let st = json.createParseStream([])
        let got = []
        st.on('data', (d) => got.push(d))
        for (let c of Buffer.from(s)) {
            b[0] = c
            st.write(b)
            b[0] = 0
        }
        st.end()
        assert.deepStrictEqual(got, [JSON.parse(s)])
    })

    //R1-7: intoStream之reader(size)於小size時: 塊尾為高代理且下一碼為低代理則少取一碼, size為1時多取一碼; 其餘情形照原size切
    it(`should not split a surrogate pair when reader of intoStream is called with small sizes`, async function() {
        let run = (input, size) => new Promise((resolve) => {
            let s2 = intoStream(input)
            s2._from(size, (err, chunk) => resolve({ err, chunk: chunk === null ? null : String(chunk) })) //直接呼叫其reader(from2之_from)
        })
        let h = emoji[0]
        let l = emoji[1]
        let cu = (c) => String.fromCharCode(c)
        let cases = [
            //[輸入, size, 期望之塊]
            [emoji + 'a' + emoji, 1, emoji], //size=1落在代理對起點: 多取一碼
            [emoji + 'a' + emoji, 2, emoji], //size=2恰為完整代理對
            [emoji + 'a' + emoji, 3, emoji + 'a'],
            [emoji + 'a' + emoji, 4, emoji + 'a'], //size=4使塊尾為第二個代理對之高代理: 少取一碼
            [emoji + 'a' + emoji, 5, emoji + 'a' + emoji], //size等於輸入長度
            ['ab' + emoji, 3, 'ab'], //塊尾為高代理: 少取一碼
            ['ab' + emoji, 4, 'ab' + emoji],
            ['abcd', 2, 'ab'], //無代理對: 照原size
            [h + 'a', 1, h], //孤立高代理後接非低代理: 不調整
            ['a' + h + 'b', 2, 'a' + h], //同上, 塊尾為高代理但下一碼非低代理
            [l + l, 1, l], //孤立低代理: 不調整
            ['a' + emoji, 2, 'a'], //size=2且代理對跨於索引1與2: 少取一碼(n大於1之邊界)
            //代理範圍之邊界碼元(hi須為D800至DBFF, lo須為DC00至DFFF): 逐碼元檢查邊界內外
            ['xy' + cu(0xd800) + cu(0xdc00), 3, 'xy'], //hi=D800(下界)、lo=DC00(下界): 調整
            ['xy' + cu(0xdbff) + cu(0xdfff), 3, 'xy'], //hi=DBFF(上界)、lo=DFFF(上界): 調整
            ['xy' + cu(0xd7ff) + cu(0xdc00), 3, 'xy' + cu(0xd7ff)], //hi=D7FF(低於下界): 不調整
            ['xy' + cu(0xdc00) + cu(0xdc00), 3, 'xy' + cu(0xdc00)], //hi=DC00(高於上界): 不調整
            ['xy' + cu(0xd800) + cu(0xdbff), 3, 'xy' + cu(0xd800)], //lo=DBFF(低於下界): 不調整
            ['xy' + cu(0xdbff) + cu(0xe000), 3, 'xy' + cu(0xdbff)], //lo=E000(高於上界): 不調整
        ]
        for (let [input, size, want] of cases) {
            let r = await run(input, size)
            assert.strictEqual(r.err, null)
            assert.ok(r.chunk === want, `input len=${input.length} size=${size}: got ${JSON.stringify(r.chunk)} want ${JSON.stringify(want)}`)
        }
        //size不是1至長度之整數時不調整(未給整份輸出、0為空塊)
        assert.strictEqual((await run('abc', undefined)).chunk, 'abc')
        assert.strictEqual((await run('abc', 0)).chunk, '')
        assert.strictEqual((await run(emoji, 5)).chunk, emoji)
        //Buffer輸入(位元組)不使用碼元判斷, 依size切分
        let rb = await run(Buffer.from('abcdef'), 3)
        assert.strictEqual(rb.err, null)
        assert.strictEqual(rb.chunk, 'abc')
    })

})
