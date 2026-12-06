/* eslint-disable no-new-wrappers */
// 測試輔助: 以固定種子產生隨機字串/值/JSON文字, 供與JSON.parse、JSON.stringify對拍(不帶.test.中綴, 不被runner抓取)
// 注意: 字元一律以數字碼點產生(String.fromCharCode/fromCodePoint), 避免原始碼內出現被工具解碼之跳脫序列


//mulberry32, 固定種子之偽隨機數產生器
export function mkRng(seed) {
    let a = seed >>> 0
    return function() {
        a |= 0
        a = (a + 0x6D2B79F5) | 0
        let t = Math.imul(a ^ (a >>> 15), 1 | a)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

export function ri(r, n) {
    return Math.floor(r() * n)
}

export function pick(r, arr) {
    return arr[ri(r, arr.length)]
}

//單一碼元之特殊字元池(含: 控制字元、引號、反斜線、DEL、C1控制、JSON.stringify不跳脫但舊版跳脫之字元、U+2028/2029、BOM、U+FFFD、U+FFFF)
let specialUnits = [0x00, 0x01, 0x08, 0x09, 0x0a, 0x0c, 0x0d, 0x1f, 0x22, 0x5c, 0x2f, 0x7f, 0x80, 0x9f, 0xad, 0x600, 0x70f, 0x200b, 0x200c, 0x2028, 0x2029, 0x202f, 0x2060, 0xfeff, 0xfff0, 0xfffd, 0xffff]
//孤立代理碼元
let loneUnits = [0xd800, 0xd83d, 0xdbff, 0xdc00, 0xde00, 0xdfff]
//補充平面碼點
let astralCps = [0x10000, 0x1f600, 0x1f4a9, 0x20000, 0x2a6d6, 0x10ffff]
//BMP一般字元
let bmpCps = [0x61, 0x7a, 0x30, 0x20, 0x7e, 0xe9, 0x4e2d, 0x6587, 0x3042, 0xac00]

/**
 * 產生隨機字串
 *
 * @param {Function} r 偽隨機函數
 * @param {Number} [maxLen=12] 最大長度(碼點數)
 * @param {Boolean} [lone=false] 是否含孤立代理
 * @returns {String} 回傳字串
 */
export function genString(r, maxLen = 12, lone = false) {
    let n = ri(r, maxLen + 1)
    let s = ''
    for (let i = 0; i < n; i++) {
        let k = r()
        if (k < 0.35) {
            s += String.fromCodePoint(pick(r, bmpCps))
        }
        else if (k < 0.6) {
            s += String.fromCharCode(pick(r, specialUnits))
        }
        else if (k < 0.85) {
            s += String.fromCodePoint(pick(r, astralCps))
        }
        else if (lone) {
            s += String.fromCharCode(pick(r, loneUnits))
        }
        else {
            s += String.fromCodePoint(pick(r, astralCps))
        }
    }
    return s
}

//物件鍵(含空字串鍵、數字鍵、特殊字元鍵)
export function genKey(r, lone = false) {
    let k = r()
    if (k < 0.15) return ''
    if (k < 0.3) return String(ri(r, 12))
    if (k < 0.7) return pick(r, ['a', 'b', 'c', 'key', 'k1', 'k2', 'value', 'x y', '__proto__'])
    return genString(r, 5, lone)
}

//JSON可表示之數字(有限數; 含-0、極大極小、整數與小數)
export function genNumber(r) {
    let k = r()
    if (k < 0.3) return ri(r, 2000) - 1000
    if (k < 0.5) return (r() - 0.5) * 2000
    if (k < 0.6) return -0
    if (k < 0.7) return pick(r, [0, 1, -1, 1e21, 1e-7, 123456789012345680000, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER, Number.MAX_VALUE, Number.MIN_VALUE, 5e-324, 1.7976931348623157e308])
    if (k < 0.85) return Math.pow(10, ri(r, 40) - 20) * (r() + 0.1)
    return Math.round(r() * 1e9) / 1e3
}

/**
 * 產生JSON可表示之隨機值(null、布林、有限數、字串、陣列、物件), 供parse對拍
 *
 * @param {Function} r 偽隨機函數
 * @param {Number} [depth=3] 最大巢狀深度
 * @param {Boolean} [lone=false] 字串是否含孤立代理
 * @returns {*} 回傳值
 */
export function genJsonValue(r, depth = 3, lone = false) {
    let k = r()
    if (depth <= 0 || k < 0.45) {
        let t = r()
        if (t < 0.1) return null
        if (t < 0.2) return true
        if (t < 0.3) return false
        if (t < 0.55) return genNumber(r)
        return genString(r, 12, lone)
    }
    if (k < 0.7) {
        let n = ri(r, 6)
        let a = []
        for (let i = 0; i < n; i++) a.push(genJsonValue(r, depth - 1, lone))
        return a
    }
    let n = ri(r, 6)
    let o = {}
    for (let i = 0; i < n; i++) {
        let key = genKey(r, lone)
        let val = genJsonValue(r, depth - 1, lone)
        if (key === '__proto__') {
            //以defineProperty建立同名自有屬性(賦值會改設原型), 與JSON.parse之結果同形
            Object.defineProperty(o, key, { value: val, enumerable: true, writable: true, configurable: true })
        }
        else {
            o[key] = val
        }
    }
    return o
}

class Pt {
    constructor() {
        this.x = 1
        this.y = [2, 3]
    }

    get g() {
        return 'getter-not-own'
    }
}

/**
 * 產生JSON.stringify有定義之各種輸入(含: 空字串鍵、NaN與Infinity、undefined/函數/Symbol值、toJSON(含取鍵名)、
 * Number/String/Boolean包裝物件、Date、稀疏陣列、Map/Set/類別實例/typedArray、巢狀), 供stringify對拍
 * 不含: Promise/thenable/Readable(串流特性, 刻意與JSON.stringify不同)、BigInt與循環參照(JSON.stringify拋錯, 另案測試)
 *
 * @param {Function} r 偽隨機函數
 * @param {Number} [depth=3] 最大巢狀深度
 * @returns {*} 回傳值
 */
export function genAnyValue(r, depth = 3, pool = []) {
    let k = r()
    if (depth <= 0 || k < 0.4) {
        let t = r()
        if (t < 0.05) return null
        if (t < 0.1) return undefined
        if (t < 0.15) return true
        if (t < 0.2) return false
        if (t < 0.25) return NaN
        if (t < 0.3) return pick(r, [Infinity, -Infinity])
        if (t < 0.35) {
            return function() {
                return 1
            }
        }
        if (t < 0.4) return Symbol('s')
        if (t < 0.5) return new Date(pick(r, [0, 1e12, -1e12, 8.64e15, NaN]))
        if (t < 0.55) return new Number(genNumber(r))
        if (t < 0.6) return new String(genString(r, 6, true))
        if (t < 0.65) return new Boolean(r() < 0.5)
        if (t < 0.7) {
            return {
                toJSON: function(key) {
                    return 'toJSON(' + key + ')'
                }
            }
        }
        if (t < 0.75) {
            let retSym = r() < 0.5 //toJSON回傳Symbol(成員略過、陣列為null)或undefined
            return {
                toJSON: function() {
                    return retSym ? Symbol('t') : undefined
                }
            }
        }
        if (t < 0.8) return pick(r, [new Map([[1, 2]]), new Set([1, 2]), new Uint8Array([1, 2, 3]), new Pt(), new ArrayBuffer(4), /re/g, new Error('e')])
        if (t < 0.9) return genNumber(r)
        return genString(r, 12, true)
    }
    if (pool.length > 0 && r() < 0.1) return pick(r, pool) //共享參照(同一物件出現多處, 非循環): 已建完之物件/陣列才入池, 不會成為自身之後代
    if (k < 0.65) {
        let n = ri(r, 6)
        let a = []
        for (let i = 0; i < n; i++) a.push(genAnyValue(r, depth - 1, pool))
        if (r() < 0.15 && n > 1) delete a[ri(r, n)] //稀疏陣列
        pool.push(a)
        return a
    }
    let n = ri(r, 6)
    let o = {}
    for (let i = 0; i < n; i++) {
        let key = genKey(r, true)
        let val = genAnyValue(r, depth - 1, pool)
        if (key === '__proto__') {
            Object.defineProperty(o, key, { value: val, enumerable: true, writable: true, configurable: true })
        }
        else {
            o[key] = val
        }
    }
    if (r() < 0.1) o[Symbol('k')] = 1 //Symbol鍵不輸出
    if (r() < 0.1) Object.defineProperty(o, 'hidden', { value: 1, enumerable: false }) //不可列舉不輸出
    if (r() < 0.1) {
        o.toJSON = function(key) {
            return { by: 'toJSON', key, n: Object.keys(this).length }
        }
    }
    pool.push(o)
    return o
}

/**
 * 產生JSON文字(合法), 隨機縮排
 *
 * @param {Function} r 偽隨機函數
 * @param {Boolean} [lone=false] 字串是否含孤立代理
 * @returns {{ text: String, value: * }} 回傳文字與其值
 */
export function genJsonText(r, lone = false) {
    let value = genJsonValue(r, 3, lone)
    let space = pick(r, [0, 0, 0, 1, 2, '\t'])
    let text = JSON.stringify(value, null, space)
    return { text, value }
}
