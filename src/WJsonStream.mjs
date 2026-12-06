// import intoStream from 'into-stream'
import intoStream from './intoStream.mjs' //into-stream的index.js內實際是es6的module, mocha識別js為用require讀故會報錯, 另外fork出來改寫
// import JSONStream from 'JSONStream'
import JSONStream from './JSONStream.mjs' //through內無法轉換stream, 故只好fork出來改寫, 且只改寫parse函數
// import JsonStreamStringify from 'json-stream-stringify'
// import JsonStreamStringify from 'json-stream-stringify/lib/umd.js'
// import JsonStreamStringify from 'json-stream-stringify/lib/umd.polyfill.js'
import JsonStreamStringify from './JsonStreamStringify.mjs' //json-stream-stringify需使用umd.polyfill否則會出現setImmediate is not defined, 也無法通過node polyfill修改, 另外fork出來改寫
import isestr from 'wsemi/src/isestr.mjs'
import isearr from 'wsemi/src/isearr.mjs'
import isarr from 'wsemi/src/isarr.mjs'
import isobj from 'wsemi/src/isobj.mjs'
import isundefined from 'wsemi/src/isundefined.mjs'
import j2o from 'wsemi/src/j2o.mjs'
import o2j from 'wsemi/src/o2j.mjs'
import genPm from 'wsemi/src/genPm.mjs'


//孤立代理(unpaired surrogate)之偵測, 使用u旗標(以碼點比對, 成對之代理對視為單一碼點故不會命中), 不使用lookbehind(舊版Safari不支援), 字元範圍以花括號寫法表示(U+D800至U+DFFF)
let rxLoneSurrogate = /[\u{d800}-\u{dfff}]/u

//jsonparse會誤判或損壞之文字形式, 命中者改交JSON.parse處理(只多不漏: 字串內出現同形文字者亦會命中, 僅失去串流, 結果仍正確):
//(1)反斜線加u之後不足4位十六進位數字(jsonparse把冒號等0x3A至0x3F字元當十六進位數字, 使無效之跳脫被放行);
//(2)反斜線加u加U+D800至U+DFFF之代理碼元(孤立者無法以UTF-8位元組表示而被轉為U+FFFD, 且與後續字元之順序可能錯亂);
//(3)前導零之整數(如007, jsonparse視為字串而不報錯, JSON不允許前導零), 以開頭或空白、逗號、冒號、左中括號之後接0再接數字判斷;
//(4)__proto__鍵(jsonparse以賦值建物件, 會改設原型或遺失該鍵, JSON.parse則建立同名自有屬性)
let rxRiskyText = /\\u(?![0-9a-fA-F]{4})|\\u[dD][89a-fA-F]|(?:^|[\s,:[])0[0-9]|__proto__/


/**
 * Promise化的JSON.parse
 *
 * 失敗之通道: 輸入為空字串或非字串時視為無內容, resolve空物件{}; 輸入為非空字串但不是合法JSON時reject(Error), 不再回傳{}(原版會吞掉錯誤, 與合法之{}無從分辨)
 *
 * @param {String} str 輸入字串
 * @return {Promise} 回傳Promise，resolve代表parse成功，回傳解析結果(物件、陣列或原始值)，reject代表失敗，回傳錯誤訊息
 */
async function parse(str) {

    //check
    if (!isestr(str)) {
        return {}
    }

    //j2o, 以returnWithStateAndMsg取得成敗, 不以回傳值判斷(解析失敗之預設回傳{}與合法之{}相同)
    let r = j2o(str, { returnWithStateAndMsg: true })
    if (r.state !== 'success') {
        throw new Error(r.msg)
    }

    return r.msg
}


/**
 * 以stream為基底的JSON.parse
 *
 * 失敗之通道同parse: 輸入為空字串或非字串時resolve空物件{}; 輸入為非空字串但不是合法JSON(含截斷、尾隨逗號、多個根值、空白)時reject(Error)
 * 輸入含孤立代理字元(如U+D800單獨出現)時, 串流所用之UTF-8位元組無法表示孤立代理(會被轉為U+FFFD); 輸入含代理碼元之跳脫(反斜線加u加U+D800至U+DFFF)或不足4位十六進位之跳脫時, jsonparse會損壞或放行無效內容;
 * 另輸入含前導零之整數(如007)或__proto__時, jsonparse會放行或改設原型; 這些情形皆改以JSON.parse解析(不串流), 使結果與parse相同
 * 與parse(JSON.parse)之已知差異: 純數字且無法精確表示之整數字面值(如12345678901234567890)以字串回傳(jsonparse特性, 保留大整數ID之精度)
 *
 * @param {String} str 輸入字串
 * @return {Promise} 回傳Promise，resolve代表parse成功，回傳解析結果(物件、陣列或原始值)，reject代表失敗，回傳錯誤訊息
 */
function parseByStream(str) {

    //check
    if (!isestr(str)) {
        return Promise.resolve({})
    }

    //含孤立代理或jsonparse會誤判之文字形式, 改用parse
    if (rxLoneSurrogate.test(str) || rxRiskyText.test(str)) {
        return parse(str)
    }

    //pm
    let pm = genPm()

    //root, 以onRoot取得整個根值(含0、false、空字串、null), 不再包一層物件: 原做法以{"__system__":...}包裝, 輸入之逗號與括號可破壞包裝而使無效輸入通過, 且null不會被送出
    let nRoot = 0
    let root
    let onRoot = function(v) {
        nRoot++
        root = v
    }

    //sourceStream
    let sourceStream = intoStream(str)

    //parseStream
    let parseStream = JSONStream.parse(null, null, onRoot)

    //onEnd, 須恰有一個根值, 0個(僅空白)或多個(如'1 2')皆非合法JSON; 已發生error時pm已reject, 此處之reject不生效
    parseStream.on('end', function() {
        if (nRoot === 1) {
            pm.resolve(root)
        }
        else if (nRoot === 0) {
            pm.reject(new Error('Invalid JSON (Unexpected end of JSON input)'))
        }
        else {
            pm.reject(new Error('Invalid JSON (Unexpected multiple values)'))
        }
    })

    //onError
    parseStream.on('error', function(err) {
        pm.reject(err)
    })

    //pipe
    sourceStream.pipe(parseStream)

    return pm
}


/**
 * JSON反序列化的stream
 *
 * 失敗之通道: 輸入結束時JSON尚未完整(截斷)、或遇尾隨逗號(如[1,])、值缺漏(如{"a":})、不合JSON文法之數字(如1.)等無效內容時, 發出error事件(截斷時原版不發error); 未監聽error事件時依EventEmitter慣例拋出
 * 串流特性之寬鬆(已知差異, 與parse、parseByStream不同): 允許多個根值串接(如{"a":1}{"b":2})、不檢查\u跳脫之十六進位位數(jsonparse特性)、
 * 前導零整數(如007)與無法精確表示之大整數字面值(如12345678901234567890)以字串送出、孤立代理字元轉為U+FFFD
 *
 * @param {String|Array} [filter='$*'] 輸入過濾字串或陣列，預設'$*'
 * @return {Stream} 回傳Stream，為Nodejs的stream物件
 */
function createParseStream(filter) {
    //無法運行於web worker內, 因會被編譯成async function

    //check
    if (!isestr(filter) && !isearr(filter)) {
        filter = '$*'
    }

    return JSONStream.parse(filter)
}


/**
 * Promise化的JSON.stringify
 *
 * 失敗之通道: 不reject, 無法序列化之頂層值(undefined、函數、Symbol)與序列化失敗(循環參照、BigInt)皆resolve空字串''(與stringifyByStream之reject不同)
 *
 * @param {Object|Array} data 輸入物件或陣列
 * @return {Promise} 回傳Promise，resolve代表序列化成功，回傳序列化字串，reject代表失敗，回傳錯誤訊息
 */
async function stringify(data) {

    //o2j, 與JSON.stringify相同; 無法序列化之頂層值(undefined、函數、Symbol)與序列化失敗(循環參照、BigInt)皆回傳空字串''
    let r = o2j(data)

    return typeof r === 'string' ? r : ''
}


/**
 * 以stream為基底的JSON.stringify
 *
 * 輸出與JSON.stringify逐位相同(JSON.stringify有定義之輸入), 差異僅有: (1)undefined、函數、Symbol之頂層值回傳空字串''(JSON.stringify回傳undefined);
 * (2)值為Promise(含thenable, 及toJSON回傳者)時會等待其結果再序列化, 值為Readable stream時會讀取其內容序列化(皆為串流特性);
 * (3)無遞迴深度限制(以堆疊迭代, 不會因巢狀過深而爆堆疊); (4)BigInt包裝物件(Object(1n))輸出{}(JSON.stringify拋錯), 跨realm之Number/String/Boolean物件與toJSON不辨識
 * 失敗之通道: 序列化失敗(循環參照、BigInt、toJSON或getter拋錯)時reject, 一律回傳Promise(含原始值與undefined)
 *
 * @param {Object|Array} data 輸入物件或陣列
 * @return {Promise} 回傳Promise，resolve代表序列化成功，回傳序列化字串，reject代表失敗，回傳錯誤訊息
 */
function stringifyByStream(data) {
    let stringified = ''

    //原始值(含undefined、函數、Symbol)無需串流, 直接以o2j(JSON.stringify)取得, 不再手拼字串(原做法對字串不跳脫、對NaN與Infinity原樣輸出而產生非法JSON)
    if (data === null || typeof data !== 'object') {
        if (isundefined(data)) {
            return Promise.resolve('')
        }
        let r = o2j(data, false, { returnWithStateAndMsg: true })
        if (r.state !== 'success') {
            return Promise.reject(new Error(r.msg))
        }
        return Promise.resolve(typeof r.msg === 'string' ? r.msg : '')
    }

    //pm
    let pm = genPm()

    //stringifyStream, 建構時即會取toJSON與檢查循環參照, 可能同步拋錯, 轉為reject
    let stringifyStream
    try {
        stringifyStream = new JsonStreamStringify(data, null, null, false)
    }
    catch (err) {
        pm.reject(err)
        return pm
    }

    //onData
    stringifyStream.on('data', function(chunk) {
        stringified += chunk
    })

    //onEnd
    stringifyStream.on('end', function() {
        pm.resolve(stringified)
    })

    //onError
    stringifyStream.on('error', function(err) {
        pm.reject(err)
    })

    return pm
}


/**
 * JSON序列化的stream
 *
 * @param {Object|Array} data 輸入物件或陣列
 * @return {Stream} 回傳Stream，為Nodejs的stream物件
 */
function createStringifyStream(data) {
    //無法運行於web worker內, 因會被編譯成async function

    //check
    if (!isobj(data) && !isarr(data)) {
        throw new Error('data is not object or array')
    }

    return new JsonStreamStringify(data, null, null, false)
}


/**
 * 基於串流stream的JSON序列化(stringify)與反序列化(parse)
 *
 * @returns {Object} 回傳物件，其具有stringify、stringifyByStream、createParseStream、parse、parseByStream、createStringifyStream
 */
let WJsonStream = {
    parse,
    parseByStream,
    createParseStream,
    stringify,
    stringifyByStream,
    createStringifyStream,
}

export default WJsonStream

