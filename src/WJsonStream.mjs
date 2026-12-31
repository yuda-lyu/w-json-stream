// import intoStream from 'into-stream'
import intoStream from './intoStream.mjs' //into-stream的index.js內實際是es6的module, mocha識別js為用require讀故會報錯, 另外fork出來改寫
// import JSONStream from 'JSONStream'
import JSONStream from './JSONStream.mjs' //through內無法轉換stream, 故只好fork出來改寫, 且只改寫parse函數
// import JsonStreamStringify from 'json-stream-stringify'
// import JsonStreamStringify from 'json-stream-stringify/lib/umd.js'
// import JsonStreamStringify from 'json-stream-stringify/lib/umd.polyfill.js'
import JsonStreamStringify from './JsonStreamStringify.mjs' //json-stream-stringify需使用umd.polyfill否則會出現setImmediate is not defined, 也無法通過node polyfill修改, 另外fork出來改寫
import isestr from 'wsemi/src/isestr.mjs'
import isbol from 'wsemi/src/isbol.mjs'
import isundefined from 'wsemi/src/isundefined.mjs'
import j2o from 'wsemi/src/j2o.mjs'
import o2j from 'wsemi/src/o2j.mjs'
import genPm from 'wsemi/src/genPm.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'


//孤立代理(unpaired surrogate)之偵測, 使用u旗標(以碼點比對, 成對之代理對視為單一碼點故不會命中), 不使用lookbehind(舊版Safari不支援), 字元範圍以花括號寫法表示(U+D800至U+DFFF)
let rxLoneSurrogate = /[\u{d800}-\u{dfff}]/u

//jsonparse會誤判或損壞之文字形式, 命中者改交JSON.parse處理(只多不漏: 字串內出現同形文字者亦會命中, 僅失去串流, 結果仍正確):
//(1)反斜線加u之後不足4位十六進位數字(jsonparse把冒號等0x3A至0x3F字元當十六進位數字, 使無效之跳脫被放行);
//(2)反斜線加u加U+D800至U+DFFF之代理碼元(孤立者無法以UTF-8位元組表示而被轉為U+FFFD, 且與後續字元之順序可能錯亂);
//(3)前導零之整數(如007, jsonparse視為字串而不報錯, JSON不允許前導零), 以開頭或空白、逗號、冒號、左中括號之後接0再接數字判斷
let rxRiskyText = /\\u(?![0-9a-fA-F]{4})|\\u[dD][89a-fA-F]|(?:^|[\s,:[])0[0-9]/


//輸入無效與失敗之固定訊息(不含輸入值)
let MSG_STR = 'invalid str: must be a string'
let MSG_JSON = 'invalid str: must be a valid JSON text'
let MSG_DATA = 'invalid data: must be serializable to JSON'
let MSG_FILTER = 'invalid filter: must be a non-empty string or an array'


//serialize, 以JSON.stringify序列化, JSON.stringify得undefined者(undefined、函數、Symbol)為空字串'', 失敗則拋錯(訊息固定, 原因附於cause)
function serialize(data) {
    if (isundefined(data)) {
        return ''
    }
    let cause = null
    let r = o2j(data, false, {
        returnWithStateAndMsg: true,
        funLog: (label, safe, detail) => {
            cause = detail
        },
    })
    if (r.state !== 'success') {
        throw new Error(MSG_DATA, { cause })
    }
    return typeof r.msg === 'string' ? r.msg : ''
}


//pickFilter, 檢查並取得過濾設定: 未給(undefined、null)為'$*', 陣列取其副本, 給了而無效則拋錯
function pickFilter(filter) {
    if (filter === undefined || filter === null) {
        return '$*'
    }
    if (Array.isArray(filter)) {
        let fs = []
        for (let i = 0; i < filter.length; i++) {
            let v = filter[i]
            if (v === null || !['string', 'boolean', 'function', 'object'].includes(typeof v)) {
                throw new Error(`invalid filter[${i}]: must be a string, boolean, function or object`)
            }
            fs.push(v)
        }
        return fs
    }
    if (!isestr(filter)) {
        throw new Error(MSG_FILTER)
    }
    return filter
}


/**
 * Promise化的JSON.parse
 *
 * 失敗之通道: 輸入不是字串(含未給)、或為非空字串但不是合法JSON時reject(Error), 訊息固定而不含輸入值; 輸入為空字串時視為無內容, resolve空物件{}
 *
 * @param {String} str 輸入字串
 * @return {Promise} 回傳Promise，resolve代表parse成功，回傳解析結果(物件、陣列或原始值)，reject代表失敗，回傳錯誤訊息
 */
async function parse(str) {

    //check
    if (typeof str !== 'string') {
        throw new Error(MSG_STR)
    }
    if (str === '') {
        return {}
    }

    //j2o, 以returnWithStateAndMsg取得成敗, 不以回傳值判斷(解析失敗之預設回傳{}與合法之{}相同)
    let r = j2o(str, { returnWithStateAndMsg: true })
    if (r.state !== 'success') {
        throw new Error(MSG_JSON)
    }

    return r.msg
}


/**
 * 以stream為基底的JSON.parse
 *
 * 失敗之通道同parse: 輸入不是字串(含未給)、或為非空字串但不是合法JSON(含截斷、尾隨逗號、多個根值、空白)時reject(Error); 輸入為空字串時resolve空物件{}
 * 錯誤訊息只含位置(UTF-8位元組位置, 自0起算), 不含輸入之字元; 改以JSON.parse解析之輸入(見下)其訊息同parse而不含位置
 * 各種寫法之鍵(含以跳脫書寫者)與JSON.parse之結果相同
 * 輸入含孤立代理字元(如U+D800單獨出現)時, 串流所用之UTF-8位元組無法表示孤立代理(會被轉為U+FFFD); 輸入含代理碼元之跳脫(反斜線加u加U+D800至U+DFFF)或不足4位十六進位之跳脫時, jsonparse會損壞或放行無效內容;
 * 另輸入含前導零之整數(如007)時, jsonparse會放行; 這些情形皆改以JSON.parse解析(不串流), 使結果與parse相同
 * 與parse(JSON.parse)之已知差異: 純數字且無法精確表示之整數字面值(如12345678901234567890)以字串回傳(jsonparse特性, 保留大整數ID之精度)
 *
 * @param {String} str 輸入字串
 * @return {Promise} 回傳Promise，resolve代表parse成功，回傳解析結果(物件、陣列或原始值)，reject代表失敗，回傳錯誤訊息
 */
function parseByStream(str) {

    //非字串與空字串由parse處理(reject或resolve空物件{})
    if (!isestr(str)) {
        return parse(str)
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
 * 失敗之通道: 輸入結束時JSON尚未完整(截斷)、或遇尾隨逗號(如[1,])、值缺漏(如{"a":})、不合JSON文法之數字(如1.)等無效內容時, 發出error事件(只發一次, 訊息只含UTF-8位元組位置而不含輸入之字元); 未監聽error事件時依EventEmitter慣例拋出
 * filter或其元素無效時同步拋錯; filter之函數回傳Promise(含thenable)時發出error事件
 * 寫入: write(chunk[, callback])與end([chunk][, callback]), chunk須為字串或Uint8Array(含Buffer), 可於任意位元組切開, 其他型別發出error事件; 字串一律以UTF-8處理, 不使用編碼參數; callback於處理後以null或Error呼叫一次
 * 銷毀(destroy)後不再處理輸入與發出close以外之事件
 * null之送出: 物件模式之串流以null代表結束, 不能以data送出null, 故預設略過過濾所得之null值(巢狀於物件或陣列內之null不受影響); 須取得null者請給opt.withKey為true
 * 各種寫法之鍵(含以跳脫書寫者)與JSON.parse之結果相同
 * 串流特性之寬鬆(已知差異, 與parse、parseByStream不同): 允許多個根值串接(如{"a":1}{"b":2})、不檢查\u跳脫之十六進位位數(jsonparse特性)、
 * 前導零整數(如007)與無法精確表示之大整數字面值(如12345678901234567890)以字串送出、孤立代理字元轉為U+FFFD
 *
 * @param {String|Array} [filter='$*'] 輸入過濾字串或陣列，未給(undefined、null)為'$*'(第一層之各子值，以{ value, key }送出)。字串以「.」分層且不可為空字串；陣列之元素可為字串(鍵名，空字串即空字串鍵)、布林(true為任意鍵)、RegExp、函數或物件({ recurse: true }、{ emitKey: true }、{ emitPath: true })，空陣列[]代表根值
 * @param {Object} [opt={}] 輸入設定物件，非一般物件者視為未給，預設{}
 * @param {Boolean} [opt.withKey=false] 輸入是否以{ key, value }送出各值布林值，為true時value可為null，key為該值之鍵名字串或陣列索引數字，根值為undefined；非布林者視為未給，預設false
 * @param {Boolean} [opt.debug=false] 輸入是否於opt之鍵無效時輸出警告布林值，警告不含傳入之值，預設false
 * @param {Function} [opt.funLog=null] 輸入警告輸出函數，格式為(msg, info)=>{}，未給則用console.warn，預設null
 * @return {Stream} 回傳Stream，為Nodejs的stream物件
 * @example
 *
 * let s = WJsonStream.createParseStream('$*', { withKey: true })
 * s.on('data', (d) => console.log(d))
 * s.end('[1,null]')
 * // => { key: 0, value: 1 }
 * // => { key: 1, value: null }
 *
 */
function createParseStream(filter, opt = {}) {
    //無法運行於web worker內, 因會被編譯成async function

    //check
    filter = pickFilter(filter)

    //withKey
    let rd = getOptReader('w-json-stream createParseStream', opt, { known: ['withKey'] })
    let withKey = rd('withKey', false, isbol, 'a boolean', 'false')

    return JSONStream.parse(filter, null, null, withKey)
}


/**
 * Promise化的JSON.stringify
 *
 * 失敗之通道: 序列化失敗(循環參照、BigInt、toJSON或getter拋錯)時reject, 同stringifyByStream, 訊息固定, 原因附於cause; JSON.stringify得undefined之頂層值(undefined、Symbol、沒有toJSON之函數)resolve空字串''
 *
 * @param {*} data 輸入任意資料
 * @return {Promise} 回傳Promise，resolve代表序列化成功，回傳序列化字串，reject代表失敗，回傳錯誤訊息
 */
async function stringify(data) {
    return serialize(data)
}


/**
 * 以stream為基底的JSON.stringify
 *
 * 輸出與JSON.stringify逐位相同(JSON.stringify有定義之輸入), 差異僅有: (1)JSON.stringify得undefined之頂層值(undefined、Symbol、沒有toJSON之函數)回傳空字串'';
 * (2)值為Promise(含thenable, 及toJSON回傳者)時會等待其結果再序列化, 值為Readable stream時會讀取其內容序列化(皆為串流特性);
 * (3)無遞迴深度限制(以堆疊迭代, 不會因巢狀過深而爆堆疊); (4)跨realm之包裝物件與toJSON不辨識
 * 失敗之通道: 序列化失敗(循環參照、BigInt、toJSON或getter拋錯, 資料內之Promise拒絕, Readable stream出錯、已結束、已銷毀、已被讀走一部分或流動中)時以原因本身reject(以假值拋錯或拒絕者為固定訊息), 一律回傳Promise(含原始值與undefined)
 * 結束時(成功或失敗)移除於Readable stream所加之監聽器; 失敗時一併銷毀資料內尚未讀完之Readable stream(流動中者除外), 含其後由資料內之Promise解析出者
 *
 * @param {*} data 輸入任意資料
 * @return {Promise} 回傳Promise，resolve代表序列化成功，回傳序列化字串，reject代表失敗，回傳錯誤訊息
 */
function stringifyByStream(data) {
    let stringified = ''

    //pm
    let pm = genPm()

    //stringifyStream, 建構時即會取toJSON與檢查循環參照, 可能同步拋錯, 轉為reject
    let stringifyStream
    try {

        //函數與BigInt同JSON.stringify會取其toJSON, 而結果可能為Promise: 改以只有該toJSON之物件走串流
        let root = data
        if (typeof data === 'function' || typeof data === 'bigint') {
            let toJSON = data.toJSON
            if (typeof toJSON === 'function') {
                root = { toJSON: (key) => toJSON.call(data, key) }
            }
        }

        //其餘原始值(含undefined、函數、Symbol)無需串流亦不會失敗, 直接同stringify以JSON.stringify取得, 不再手拼字串(原做法對字串不跳脫、對NaN與Infinity原樣輸出而產生非法JSON); BigInt則由串流失敗, 原因同位於內層者
        if (root === null || (typeof root !== 'object' && typeof root !== 'bigint')) {
            return stringify(root)
        }

        stringifyStream = new JsonStreamStringify(root, null, null, false)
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
 * 可接受之輸入同stringify(含Date、包裝物件、類別實例與原始值), 輸出同stringifyByStream
 * 失敗之通道: 根值於呼叫當下即知無法序列化者同步拋錯(JSON.stringify得undefined之undefined、Symbol與沒有toJSON之函數, toJSON拋錯, 根值即為不可讀之Readable stream); 其後之失敗(含根值為Promise而解析為undefined、Symbol或函數者, 資料內層之Readable stream不可讀者)發出一次error事件並結束(發close而不發end), 不再送出資料
 * 銷毀(destroy)後不再取用資料與發出其他事件; 失敗或銷毀時一併銷毀資料內尚未讀完之Readable stream(流動中者除外), 含其後由資料內之Promise解析出者, 結束時皆移除於其上所加之監聽器
 *
 * @param {*} data 輸入任意資料
 * @return {Stream} 回傳Stream，為Nodejs的stream物件
 */
function createStringifyStream(data) {
    //無法運行於web worker內, 因會被編譯成async function

    //stream, 建構時即取得根值之toJSON結果; 第5參數為根值沒有JSON可送出時須失敗
    return new JsonStreamStringify(data, null, null, false, true)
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

