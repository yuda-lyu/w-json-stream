// 測試輔助: 與JSON.parse、JSON.stringify對拍之比對函數(不帶.test.中綴, 不被runner抓取)
import assert from 'assert'

//取參考值(JSON.stringify): 回傳 { threw: Boolean, text: String|undefined }
export function refStringify(v) {
    try {
        return { threw: false, text: JSON.stringify(v) }
    }
    catch (err) {
        return { threw: true, text: undefined }
    }
}

//以Promise或同步函數取結果, 回傳 { threw, text }
async function settle(fun) {
    try {
        return { threw: false, text: await fun() }
    }
    catch (err) {
        return { threw: true, text: undefined, err }
    }
}

/**
 * 比對stringifyByStream與JSON.stringify
 * 規則: JSON.stringify拋錯 <=> 本套件reject; JSON.stringify回undefined(undefined/函數/Symbol)時本套件回空字串''(刻意差異); 其餘須逐位相同
 *
 * @param {Object} mod WJsonStream模組
 * @param {*} v 輸入
 * @returns {String|null} 無差異回傳null, 有差異回傳說明
 */
export async function diffStringifyByStream(mod, v) {
    let ref = refStringify(v)
    let got = await settle(() => mod.stringifyByStream(v))
    if (ref.threw || got.threw) {
        return ref.threw === got.threw ? null : `threw ref=${ref.threw} got=${got.threw} gotText=${JSON.stringify(got.text)}`
    }
    let want = ref.text === undefined ? '' : ref.text
    return got.text === want ? null : `ref=${JSON.stringify(want)} got=${JSON.stringify(got.text)}`
}

/**
 * 比對stringify(Promise版)與JSON.stringify, 規則同diffStringifyByStream(JSON.stringify拋錯 <=> reject)
 *
 * @param {Object} mod WJsonStream模組
 * @param {*} v 輸入
 * @returns {String|null} 無差異回傳null, 有差異回傳說明
 */
export async function diffStringify(mod, v) {
    let ref = refStringify(v)
    let got = await settle(() => mod.stringify(v))
    if (ref.threw || got.threw) {
        return ref.threw === got.threw ? null : `threw ref=${ref.threw} got=${got.threw} gotText=${JSON.stringify(got.text)}`
    }
    let want = ref.text === undefined ? '' : ref.text
    return got.text === want ? null : `ref=${JSON.stringify(want)} got=${JSON.stringify(got.text)}`
}

//以createStringifyStream取得全文(Buffer片段以utf8解碼), 失敗(建構拋錯或stream error)時 threw=true
export async function viaCreateStringifyStream(mod, v) {
    return await settle(() => new Promise((resolve, reject) => {
        let s = mod.createStringifyStream(v)
        let bufs = []
        s.on('data', (c) => bufs.push(Buffer.from(c)))
        s.on('end', () => resolve(Buffer.concat(bufs).toString('utf8')))
        s.on('error', reject)
    }))
}

/**
 * 比對createStringifyStream與JSON.stringify(任意輸入; JSON.stringify拋錯或得undefined <=> 建構拋錯或stream error)
 *
 * @param {Object} mod WJsonStream模組
 * @param {*} v 輸入
 * @returns {String|null} 無差異回傳null, 有差異回傳說明
 */
export async function diffCreateStringifyStream(mod, v) {
    let ref = refStringify(v)
    let got = await viaCreateStringifyStream(mod, v)
    let none = ref.threw || ref.text === undefined
    if (none || got.threw) {
        return none === got.threw ? null : `threw ref=${none} got=${got.threw}`
    }
    return got.text === ref.text ? null : `ref=${JSON.stringify(ref.text)} got=${JSON.stringify(got.text)}`
}

//參考解析(JSON.parse): { threw, value }
export function refParse(text) {
    try {
        return { threw: false, value: JSON.parse(text) }
    }
    catch (err) {
        return { threw: true, value: undefined }
    }
}

/**
 * 比對parse或parseByStream與JSON.parse: JSON.parse拋錯 <=> reject; 否則值須deepStrictEqual(含-0與孤立代理)
 *
 * @param {Function} fun parse或parseByStream
 * @param {String} text 輸入文字
 * @returns {String|null} 無差異回傳null, 有差異回傳說明
 */
export async function diffParse(fun, text) {
    let ref = refParse(text)
    let got = await settle(() => fun(text))
    if (ref.threw || got.threw) {
        return ref.threw === got.threw ? null : `threw ref=${ref.threw} got=${got.threw} gotValue=${JSON.stringify(got.text)}`
    }
    //deepStrictEqual以Object.is比對原始值(可區分-0)
    try {
        assert.deepStrictEqual(got.text, ref.value)
    }
    catch (err) {
        return `value differs ref=${JSON.stringify(ref.value) && JSON.stringify(ref.value).slice(0, 80)} got=${JSON.stringify(got.text) && JSON.stringify(got.text).slice(0, 80)}`
    }
    return null
}

//以createParseStream('$*')取得送出之data與事件序列, 供截斷/無效輸入之比對
export function viaCreateParseStream(mod, chunks, filter, opt) {
    return new Promise((resolve) => {
        let s = mod.createParseStream(filter, opt)
        let events = []
        let done = false
        let fin = () => {
            if (!done) {
                done = true
                resolve(events)
            }
        }
        s.on('data', (d) => events.push({ type: 'data', value: d }))
        s.on('error', (e) => events.push({ type: 'error', message: e.message }))
        s.on('end', () => {
            events.push({ type: 'end' })
            fin()
        })
        try {
            for (let c of chunks) s.write(c)
            s.end()
        }
        catch (err) {
            events.push({ type: 'throw', message: err.message })
            fin()
        }
        setTimeout(fin, 1500) //防懸置
    })
}
