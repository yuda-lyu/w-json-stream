function noop() {}


/**
 * 對原生Promise掛上完成時之處理函數, 並使其拒絕不成為未處理之拒絕
 *
 * 以Promise.prototype.then能否作用於該值判定, 故另一執行環境(vm、內嵌頁框)之原生Promise亦適用; 自訂之thenable不呼叫其then(可能因此開始執行, 如資料庫查詢建構器)
 *
 * @param {*} v 輸入任意資料
 * @param {Function} [onValue] 輸入完成時之處理函數, 回呼參數為其值, 未給則不處理
 * @returns {Boolean} 回傳是否為原生Promise
 */
function onNativePromise(v, onValue = noop) {
    try {
        Promise.prototype.then.call(v, onValue, noop)
        return true
    }
    catch (err) {
        return false
    }
}


export default onNativePromise
