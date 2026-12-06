import assert from 'assert'
import json from '../src/WJsonStream.mjs'
import { mkRng, ri, pick, genJsonText } from './tools/fuzzJson.mjs'
import { diffParse, refParse, viaCreateParseStream } from './tools/parity.mjs'


//規則帳本R3: 截斷或無效之JSON輸入須報錯(parse與parseByStream為reject, createParseStream為error事件), 不得回傳{}、undefined或部分值
describe(`unit-parse-invalid`, function() {

    //前綴語料(固定種子): 合法JSON文字之每個前綴(文字長度40以內者全部, 否則抽25個); 略過純數字且無法精確表示之長整數(parseByStream為字串, 已知差異, 見R3-10)
    let prefixCorpus = (seed) => {
        let r = mkRng(seed)
        let out = []
        for (let i = 0; i < 250; i++) {
            let { text } = genJsonText(r, false)
            let cuts = []
            if (text.length <= 40) for (let c = 1; c < text.length; c++) cuts.push(c)
            else for (let j = 0; j < 25; j++) cuts.push(1 + ri(r, text.length - 1))
            for (let c of cuts) {
                let p = text.slice(0, c)
                if (!/[0-9]{16,}/.test(p)) out.push(p)
            }
        }
        return out
    }

    //突變語料(固定種子): 合法JSON文字之單字元刪除、替換或插入(每文字8個); 略過空字串(另案R3-5)與長整數(另案R3-10)
    let mutantCorpus = (seed) => {
        let r = mkRng(seed)
        let out = []
        for (let i = 0; i < 250; i++) {
            let { text } = genJsonText(r, false)
            for (let j = 0; j < 8; j++) {
                let pos = ri(r, text.length + 1)
                let kind = ri(r, 3)
                let ch = pick(r, ['{', '}', '[', ']', ',', ':', '"', ' ', 'x', '-', '.', 'e', '\\', '0', '1'])
                let m = kind === 0 ? text.slice(0, pos) + text.slice(pos + 1) : kind === 1 ? text.slice(0, pos) + ch + text.slice(pos + 1) : text.slice(0, pos) + ch + text.slice(pos)
                if (m !== '' && !/[0-9]{16,}/.test(m)) out.push(m)
            }
        }
        return out
    }

    //無效或截斷之輸入(JSON.parse皆拋錯; 皆為非空且非僅空白之字串), createParseStream對這些輸入亦須發error
    let invalidsSingle = [
        '[1,2,', '{"a":1', '{"a":', '{"a"', '{"a', '{', '[', '[1,2', '[1', '"abc', '{"a":"abc', //截斷
        'tru', 'fals', 'nul', '[tru', '{"a":nul', '-', '[-', '1e', '1e+', '0.', //字面值或數字截斷
        '[1,]', '{"a":1,}', '[1,,2]', '{"a":}', '{,}', '[,]', //尾隨逗號與值缺漏
        '{"a":1}}', '[1,2]]', '{"a":1}]', ']', '}', //多餘之結尾
        '[1 2]', '{"a" 1}', '{"a":1 "b":2}', '{a:1}', '{\'a\':1}', //缺分隔符與非法鍵
        '1.', '-.5', '1.e5', '-01', '1e5.5', '--1', '+1', '.5', //不合JSON文法之數字
        'xyz', 'undefined', 'NaN', 'Infinity', 'True', 'nulll', //非JSON字面值
        '1,"x":2', '1,"__system__":2', 'null,"a":null', '[1],"b":2', //舊版以物件包裝時可通過之輸入
        '{"__proto__":1,}', //含__proto__且無效
        '["\\u12G4"]', '"\\u12"', //跳脫序列不完整
        '"a\nb"', '"a\tb"', //字串內未跳脫之控制字元
    ]
    //串流(createParseStream)刻意或因jsonparse而放行之無效輸入(D類已知差異, 見R3-11), parse與parseByStream仍須reject
    let invalidsStreamLenient = [
        '1 2', '{"a":1}{"b":2}', '[1][2]', '"a""b"', //多個根值串接(JSONStream特性)
        '   ', '\n\t ', //僅空白(0個根值)
        '007', '[007]', '{"a":00}', '[0,05]', //前導零(jsonparse視為字串而放行)
        '"\\u00:1"', //\u後含冒號(jsonparse把0x3A至0x3F當十六進位數字)
    ]
    let invalids = invalidsSingle.concat(invalidsStreamLenient)

    //R3-1: 無效或截斷輸入, parse與parseByStream皆reject(Error), 且與JSON.parse拋錯一致
    it(`should reject ${invalids.length} invalid or truncated inputs when parse and parseByStream`, async function() {
        for (let s of invalids) {
            assert.ok(refParse(s).threw, `fixture is invalid for JSON.parse: ${JSON.stringify(s)}`) //前提: JSON.parse確實拋錯
            for (let [name, fun] of [['parse', json.parse], ['parseByStream', json.parseByStream]]) {
                let err = null
                let val
                try {
                    val = await fun(s)
                }
                catch (e) {
                    err = e
                }
                assert.ok(err instanceof Error, `${name}(${JSON.stringify(s)}) must reject, got ${JSON.stringify(val)}`)
            }
        }
    })

    //R3-2: createParseStream對截斷輸入須發error事件; 對語法錯誤(單一根值之範圍內)亦發error; 且error只發一次
    it(`should emit exactly one error when createParseStream of truncated or invalid single-root inputs`, async function() {
        assert.ok(invalidsSingle.length > 50, `list length ${invalidsSingle.length}`)
        for (let s of invalidsSingle) {
            let ev = await viaCreateParseStream(json, [s])
            let errs = ev.filter((e) => e.type === 'error')
            assert.strictEqual(errs.length, 1, `${JSON.stringify(s)}: error count ${errs.length} events=${JSON.stringify(ev)}`)
            assert.ok(ev.some((e) => e.type === 'end'), `${JSON.stringify(s)}: end event`)
        }
    })

    //R3-3: 截斷之error訊息指出輸入提前結束(非補入之空白字元), 含頂層數字截斷如'-'
    it(`should report unexpected end of input when truncated`, async function() {
        for (let s of ['[1,2,', '{"a":1', '"abc', '-', '[tru']) {
            let ev = await viaCreateParseStream(json, [s])
            let e = ev.find((x) => x.type === 'error')
            assert.ok(e && /Unexpected end of JSON input/.test(e.message), `${JSON.stringify(s)}: ${e && e.message}`)
            await assert.rejects(() => json.parseByStream(s), /Unexpected end of JSON input/)
        }
    })

    //R3-4: 合法輸入須成功(含' null '、前後空白、假值根值、頂層數字無結尾字元、-0、極大指數), 值與JSON.parse相同
    it(`should resolve the same value as JSON.parse when valid inputs including ' null '`, async function() {
        let valids = [
            ' null ', 'null', ' null', 'null\n', '0', ' 0 ', '-0', '0.5', '-5', '1e5', '1.5E-3', '1e999', 'false', ' false', '""', ' "" ', '"a"', 'true', '  []  ', '{}', ' {} ', '[null]', '{"a":null}', '[[],{}]',
            '[1,2,3]', ' {"a":[1,{"b":null}]} ', '[0,1,10,100]', '{"0":0}', '[1.5,-2.5e-3]', '"x, 05"', '["\\\\u00:1"]', '"\\\\user"',
        ]
        for (let s of valids) {
            assert.ok(!refParse(s).threw, `fixture is valid for JSON.parse: ${JSON.stringify(s)}`)
            assert.strictEqual(await diffParse(json.parse, s), null, `parse ${JSON.stringify(s)}`)
            assert.strictEqual(await diffParse(json.parseByStream, s), null, `parseByStream ${JSON.stringify(s)}`)
        }
        //parseByStream(' null ')原版回傳undefined
        assert.strictEqual(await json.parseByStream(' null '), null)
        assert.strictEqual(await json.parse(' null '), null)
    })

    //R3-5: 空字串與非字串視為無內容, 回傳{}(既有約定, parse與parseByStream一致); 且一律回傳Promise
    it(`should resolve {} when input is empty string or not a string`, async function() {
        for (let v of ['', undefined, null, 123, true, {}, [], Buffer.from('[1]')]) {
            for (let fun of [json.parse, json.parseByStream]) {
                let p = fun(v)
                assert.ok(p instanceof Promise)
                assert.deepStrictEqual(await p, {})
            }
        }
    })

    //R3-6: createParseStream分段寫入: 合法分段須無error且得到資料; 截斷於段落之間亦須發error; 頂層數字無結尾字元須被結算
    it(`should handle chunked writes when createParseStream`, async function() {
        let ev = await viaCreateParseStream(json, ['[1,', '2', ',3]'])
        assert.deepStrictEqual(ev.map((e) => e.type), ['data', 'data', 'data', 'end'])
        assert.deepStrictEqual(ev.filter((e) => e.type === 'data').map((e) => e.value), [{ value: 1, key: 0 }, { value: 2, key: 1 }, { value: 3, key: 2 }])
        ev = await viaCreateParseStream(json, ['{"a":', '1', ',"b":'])
        assert.strictEqual(ev.filter((e) => e.type === 'error').length, 1)
        ev = await viaCreateParseStream(json, ['12', '3'], '$*') //頂層數字(不經'$*'送出, 但須無error)
        assert.deepStrictEqual(ev.map((e) => e.type), ['end'])
        ev = await viaCreateParseStream(json, ['  ']) //僅空白: 0個根值, 無error
        assert.deepStrictEqual(ev.map((e) => e.type), ['end'])
    })

    //R3-7: 前綴對拍: 合法JSON文字之每個前綴, parse、parseByStream與JSON.parse之accept/reject及值一致, createParseStream之error與JSON.parse拋錯一致
    it(`should agree with JSON.parse on prefixes of valid texts`, async function() {
        let n = 0
        let nReject = 0
        for (let p of prefixCorpus(31)) {
            n++
            assert.strictEqual(await diffParse(json.parse, p), null, `parse ${JSON.stringify(p)}`)
            assert.strictEqual(await diffParse(json.parseByStream, p), null, `parseByStream ${JSON.stringify(p)}`)
            let ref = refParse(p)
            if (ref.threw) nReject++
            if (p.trim() !== '') {
                let ev = await viaCreateParseStream(json, [p])
                assert.strictEqual(ev.some((e) => e.type === 'error'), ref.threw, `createParseStream ${JSON.stringify(p)}`)
            }
        }
        assert.ok(n > 2000 && nReject > 1000, `n=${n} nReject=${nReject}`)
    })

    //R3-8: 突變對拍(刪除、替換或插入單一結構字元): parse與parseByStream須與JSON.parse之accept/reject及值一致
    it(`should agree with JSON.parse on single-character mutations of valid texts`, async function() {
        let n = 0
        let nReject = 0
        let nAccept = 0
        for (let m of mutantCorpus(32)) {
            n++
            if (refParse(m).threw) nReject++
            else nAccept++
            assert.strictEqual(await diffParse(json.parse, m), null, `parse ${JSON.stringify(m)}`)
            assert.strictEqual(await diffParse(json.parseByStream, m), null, `parseByStream ${JSON.stringify(m)}`)
        }
        assert.ok(n > 1500 && nReject > 500 && nAccept > 100, `n=${n} nReject=${nReject} nAccept=${nAccept}`)
    })

    //R3-9: 對拍自驗(鑑別力): 以植入之寬鬆實作(模擬修前行為: 自動補齊未閉合之引號與括號、容忍尾隨逗號)對R3-7與R3-8之同一組語料,
    //須各有大量「JSON.parse拋錯而寬鬆實作接受」之案, 代表該語料確能觀察到修前缺陷(本套件實作於同語料之accept/reject與JSON.parse逐案一致, 見R3-7、R3-8)
    it(`should be able to observe a planted lenient parser over the same corpus (discrimination)`, async function() {
        let lenientAccepts = (text) => {
            let t = text.replace(/,(\s*[\]}])/g, '$1') //容忍尾隨逗號
            let stack = []
            let inStr = false
            let esc = false
            for (let ch of t) {
                if (inStr) {
                    if (esc) esc = false
                    else if (ch === '\\') esc = true
                    else if (ch === '"') inStr = false
                    continue
                }
                if (ch === '"') inStr = true
                else if (ch === '{') stack.push('}')
                else if (ch === '[') stack.push(']')
                else if (ch === '}' || ch === ']') stack.pop()
            }
            try {
                JSON.parse(t + (inStr ? '"' : '') + stack.reverse().join('')) //自動補齊
                return true
            }
            catch (err) {
                return false
            }
        }
        let nPrefix = 0
        for (let p of prefixCorpus(31)) {
            if (refParse(p).threw && lenientAccepts(p)) nPrefix++
        }
        let nMutant = 0
        for (let m of mutantCorpus(32)) {
            if (refParse(m).threw && lenientAccepts(m)) nMutant++
        }
        assert.ok(nPrefix > 500, `nPrefix=${nPrefix}`)
        assert.ok(nMutant > 20, `nMutant=${nMutant}`)
    })

    //R3-14: BOM開頭之文字(JSON.parse拒絕)parse與parseByStream亦須reject(退回JSON.parse之路徑與串流路徑一致)
    it(`should reject text that starts with a BOM like JSON.parse`, async function() {
        let bom = String.fromCharCode(0xfeff)
        for (let s of [bom + '{}', bom + '[1]', bom + '1', '{}' + bom]) {
            assert.ok(refParse(s).threw)
            await assert.rejects(() => json.parse(s), `parse ${JSON.stringify(s)}`)
            await assert.rejects(() => json.parseByStream(s), `parseByStream ${JSON.stringify(s)}`)
        }
    })

    //R3-13: 各失敗路徑之錯誤訊息互不相同(不只是「有reject」): 字元錯誤帶位置與前綴、結構錯誤無前綴、無效數字、提前結束、無根值、多根值; 結算頂層數字時之錯誤不被改寫為提前結束
    it(`should give a distinct error message for each failure path`, async function() {
        let EOF = /^Invalid JSON \(Unexpected end of JSON input\)$/
        let table = [
            ['{a:1}', /^Invalid JSON \(Unexpected "a" at position \d+ in state \w+\)$/], //字元錯誤: 有位置者加前綴
            ['xyz', /^Invalid JSON \(Unexpected "x" at position 0 in state \w+\)$/],
            ['[1,2]]', /^Unexpected RIGHT_BRACKET\("\]"\) in state VALUE$/], //結構錯誤: 不加前綴
            ['{"a":1}}', /^Unexpected RIGHT_BRACE\("\}"\) in state VALUE$/],
            ['{"a":}', /^Unexpected RIGHT_BRACE\("\}"\) in state VALUE$/],
            ['{"a":1,}', /^Unexpected RIGHT_BRACE\("\}"\) in state KEY$/],
            ['[1,]', /^Unexpected RIGHT_BRACKET\("\]"\) in state VALUE$/],
            ['[1 2]', /^Unexpected NUMBER\(2\) in state COMMA$/],
            ['[1.]', /^Invalid JSON \(Unexpected number\)$/], //不合文法之數字(其後有結尾字元)
            ['{"a":-.5}', /^Invalid JSON \(Unexpected number\)$/],
            ['1.', /^Invalid JSON \(Unexpected number\)$/], //頂層數字於結尾補空白結算時發現無效: 仍報數字錯誤
            ['[1,2,', EOF], //提前結束
            ['{"a":1', EOF],
            ['"abc', EOF],
            ['tru', EOF], //補空白造成之字元錯誤改報提前結束
            ['-', EOF],
            ['   ', EOF], //0個根值
            ['1 2', /^Invalid JSON \(Unexpected multiple values\)$/], //多個根值
        ]
        for (let [s, rx] of table) {
            let err = null
            try {
                await json.parseByStream(s)
            }
            catch (e) {
                err = e
            }
            assert.ok(err instanceof Error, `${JSON.stringify(s)} must reject`)
            assert.match(err.message, rx, `${JSON.stringify(s)}`)
            if (s.trim() !== '' && s !== '1 2') {
                let ev = await viaCreateParseStream(json, [s])
                let e = ev.find((x) => x.type === 'error')
                assert.ok(e, `createParseStream ${JSON.stringify(s)} must emit error`)
                assert.match(e.message, rx, `createParseStream ${JSON.stringify(s)}`)
            }
        }
    })

    //R3-12: parseByStream遇jsonparse無法精確處理之文字形式時改以JSON.parse解析(結果同parse): 孤立代理(原文與跳脫兩種)、代理碼元跳脫、\u後不足4位十六進位、前導零整數、__proto__鍵
    it(`should give the same result as parse when text has forms jsonparse can not read exactly`, async function() {
        let hi = String.fromCharCode(0xd83d)
        let lo = String.fromCharCode(0xde00)
        let emoji = String.fromCodePoint(0x1f600)
        //孤立代理(原文): JSON.parse保留, 串流之UTF-8路徑會變成U+FFFD
        for (let s of ['"a' + hi + 'b"', '"a' + lo + 'b"', '["' + hi + '","' + lo + '"]', '{"' + hi + '":1}']) {
            assert.strictEqual(await diffParse(json.parseByStream, s), null, `lone surrogate ${JSON.stringify(s)}`)
            assert.ok((await json.parseByStream(s)) !== undefined)
        }
        assert.strictEqual(await json.parseByStream('"a' + hi + 'b"'), 'a' + hi + 'b')
        //代理碼元之跳脫: 成對者還原為補充平面字元, 孤立者保留(jsonparse會轉為U+FFFD並使其後字元順序錯亂)
        assert.strictEqual(await json.parseByStream('"\\ud83d\\ude00"'), emoji)
        assert.strictEqual(await json.parseByStream('"\\ud83dxyz"'), hi + 'xyz')
        assert.strictEqual(await json.parseByStream('"\\udc00a\\u0041"'), String.fromCharCode(0xdc00) + 'aA')
        assert.strictEqual(await json.parseByStream('["\\uD83D","\\uDE00"]').then((a) => a.join('')), hi + lo)
        //__proto__鍵: 建立同名自有屬性, 不改設原型(jsonparse以賦值建物件)
        let r = await json.parseByStream('{"__proto__":{"x":1},"y":2}')
        assert.deepStrictEqual(Object.keys(r), ['__proto__', 'y'])
        assert.strictEqual(Object.getPrototypeOf(r), Object.prototype)
        assert.strictEqual(r.x, undefined)
        //前導零整數與不足4位之\u: 無效, 拒絕(其餘合法而含相似字元者不受影響)
        await assert.rejects(() => json.parseByStream('[0,01]'))
        await assert.rejects(() => json.parseByStream('"\\u12"'))
        assert.deepStrictEqual(await json.parseByStream('["x, 05","\\\\u1","a:0b",0,10,100,-0.5,0.05]'), ['x, 05', '\\u1', 'a:0b', 0, 10, 100, -0.5, 0.05])
    })

    //R3-10: 已知差異(D類, 與JSON.parse不同而刻意保留, 見帳本R3之限制): 純數字且無法精確表示之整數字面值於parseByStream為字串(jsonparse特性, 保留大整數ID精度)
    it(`should keep big digit-only integers as strings when parseByStream (documented difference)`, async function() {
        assert.strictEqual(await json.parseByStream('12345678901234567890'), '12345678901234567890')
        assert.deepStrictEqual(await json.parseByStream('[9007199254740993,123]'), ['9007199254740993', 123])
        assert.strictEqual(await json.parse('12345678901234567890'), 12345678901234567000) //parse為JSON.parse之結果
        assert.strictEqual(await json.parseByStream('12345678901234567000'), 12345678901234567000) //可精確以toString還原者仍為數字
    })

    //R3-11: 已知差異(D類): createParseStream為串流, 允許多個根值串接(JSONStream特性), 且不檢查\u跳脫之十六進位位數(jsonparse特性); parse與parseByStream則皆拒絕(R3-1)
    it(`should keep stream-only leniencies when createParseStream (documented difference)`, async function() {
        let ev = await viaCreateParseStream(json, ['{"a":1}{"b":2}'])
        assert.deepStrictEqual(ev.map((e) => e.type), ['data', 'data', 'end'])
        ev = await viaCreateParseStream(json, ['{"a":"\\u00:1"}'])
        assert.deepStrictEqual(ev.map((e) => e.type), ['data', 'end'])
    })

})
