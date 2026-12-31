//fork from: https://github.com/Faleij/json-stream-stringify/blob/master/src/JsonStreamStringify.ts
import { Readable } from 'stream'
import { StringDecoder } from 'string_decoder'
import { setImmediate } from 'timers'
import destroyStream from './destroyStream.mjs'
import onNativePromise from './onNativePromise.mjs'


//失敗之固定訊息: 沒有原因可回報, 或沒有JSON可送出
let MSG_DATA = 'invalid data: must be serializable to JSON'


let extendStatics = function(d, b) {
    extendStatics = Object.setPrototypeOf ||
        ({ __proto__: [] } instanceof Array && function (d, b) {
            d.__proto__ = b
        }) ||
        function (d, b) {
            for (let p in b) if (b.hasOwnProperty(p)) d[p] = b[p]
        }
    return extendStatics(d, b)
}

function __extends(d, b) {
    extendStatics(d, b)
    function __() {
        this.constructor = d
    }
    d.prototype = b === null ? Object.create(b) : (__.prototype = b.prototype, new __())
}

function isReadableStream(value) {
    return typeof value.read === 'function' &&
        typeof value.pause === 'function' &&
        typeof value.resume === 'function' &&
        typeof value.pipe === 'function' &&
        typeof value.once === 'function' &&
        typeof value.removeListener === 'function'
}
function getType(value) {
    if (!value) {
        return Types.Primitive
    }
    if (typeof value.then === 'function') {
        return Types.Promise
    }
    if (isReadableStream(value)) {
        return value._readableState.objectMode ? Types.ReadableObject : Types.ReadableString
    }
    if (Array.isArray(value)) {
        return Types.Array
    }
    if (typeof value === 'object' || value instanceof Object) {
        return Types.Object
    }
    return Types.Primitive
}
let Types;
(function (Types) {
    Types[Types['Array'] = 0] = 'Array'
    Types[Types['Object'] = 1] = 'Object'
    Types[Types['ReadableString'] = 2] = 'ReadableString'
    Types[Types['ReadableObject'] = 3] = 'ReadableObject'
    Types[Types['Primitive'] = 4] = 'Primitive'
    Types[Types['Promise'] = 5] = 'Promise'
})(Types || (Types = {}))
let stackItemOpen = []
stackItemOpen[Types.Array] = '['
stackItemOpen[Types.Object] = '{'
stackItemOpen[Types.ReadableString] = '"'
stackItemOpen[Types.ReadableObject] = '['
let stackItemEnd = []
stackItemEnd[Types.Array] = ']'
stackItemEnd[Types.Object] = '}'
stackItemEnd[Types.ReadableString] = '"'
stackItemEnd[Types.ReadableObject] = ']'
let processFunctionLookupTable = []
for (let _i = 0, _a = Object.entries(Types); _i < _a.length; _i++) {
    let _b = _a[_i]; let key = _b[0]; let val = _b[1]
    if (typeof val === 'number') {
        processFunctionLookupTable[val] = 'process' + key
    }
}
function escapeString(string) {
    // 原版改用Crockford(json2.js)之跳脫表, 會多跳脫U+007F至U+009F、U+2028至U+202F、U+FFF0至U+FFFF等字元(仍為合法JSON但與JSON.stringify不同),
    // 且孤立代理不跳脫(輸出時會被轉成U+FFFD), 故改為直接取JSON.stringify之結果並去掉頭尾引號, 使輸出與JSON.stringify逐位相同
    return JSON.stringify(string).slice(1, -1)
}
function quoteString(string) {
    return JSON.stringify(string)
}
function noop() {}
// 來源串流之狀態一律取自_readableState: readableEnded、readableFlowing、errored為其同值之取值器, 而瀏覽器端之stream polyfill沒有後者
// 來源串流是否已送完(已發end)
function isEnded(src) {
    return src._readableState.endEmitted
}
// 來源串流是否流動中(他人正在讀)
function isFlowing(src) {
    return src._readableState.flowing
}
// 來源串流不可再讀之原因, 可讀則回傳null
function getSourceError(src) {
    if (src._readableState.errored) {
        return src._readableState.errored
    }
    if (isEnded(src)) {
        return new Error('Readable Stream has ended before it was serialized. All stream data have been lost')
    }
    if (src.destroyed || src.closed) {
        return new Error('Readable Stream was destroyed before it ended')
    }
    return null
}
// 尚未由本輸出讀取之來源串流不可讀, 或已有資料被他人讀走(已送出過資料, 同readableDidRead)之原因, 無則回傳null
function getUnreadError(src) {
    let err = getSourceError(src)
    if (err) {
        return err
    }
    if (src._readableState.dataEmitted) {
        return isFlowing(src) ? getFlowingError() : new Error('Readable Stream was partly read before it was serialized. The data already read have been lost')
    }
    return null
}
function getFlowingError() {
    return new Error('Readable Stream is in flowing mode, data may have been lost')
}
// 釋放未讀完之來源串流; 流動中者由他人使用故不動. 銷毀至close之間可能才發error, 以noop承接, close後移除
function releaseSource(src) {
    if (typeof src.destroy !== 'function' || src._readableState.closeEmitted || isEnded(src) || isFlowing(src)) {
        return
    }
    let off = function () {
        src.removeListener('error', noop)
        src.removeListener('close', off)
    }
    src.on('error', noop)
    src.on('close', off)
    try {
        src.destroy()
    }
    catch (err) {
        off() // 來源自己之destroy拋錯, 不影響失敗原因與其他來源之釋放
    }
}
// v之屬性k是否為函數或存取器, 以屬性描述判斷而不觸發存取器
function mayCall(v, k) {
    if (!(k in v)) {
        return false
    }
    for (let p = v; p !== null; p = Object.getPrototypeOf(p)) {
        let d = Object.getOwnPropertyDescriptor(p, k)
        if (d) {
            return typeof d.value === 'function' || d.get !== undefined
        }
    }
    return false
}
// 是否為包裝物件(同一執行環境), 序列化時取其原始值
function isWrapper(v) {
    return v instanceof Number || v instanceof String || v instanceof Boolean || (typeof BigInt === 'function' && v instanceof BigInt)
}
// 走訪尚未序列化之資料, 對其中之來源串流呼叫onSource, 對原生Promise呼叫onPromise, 並使後者於輪到之前拒絕時不成為未處理之拒絕; seen為已走訪者, 不重複走訪
// 只看會被序列化之成員: 不觸發存取器, 不進入包裝物件與有toJSON或then之物件(其內部之串流不屬資料); 走訪時拋錯者(如已撤銷之Proxy)略過, 由序列化時報錯
// 走訪之先後與資料內之次序相反(由堆疊頂端取出)
function eachSource(root, seen, onSource, onPromise) {
    if (root === null || typeof root !== 'object' || seen.has(root)) {
        return
    }
    seen.add(root)
    let todo = [root]
    while (todo.length > 0) {
        let v = todo.pop()
        try {
            if (mayCall(v, 'toJSON') || isWrapper(v)) {
                continue
            }
            if (v instanceof Promise || mayCall(v, 'then')) {
                if (onNativePromise(v)) {
                    onPromise(v)
                }
                continue
            }
            if (ArrayBuffer.isView(v)) {
                continue
            }
            if ('pipe' in v && isReadableStream(v) && v._readableState) { // 無_readableState之舊式串流不能讀取, 由序列化時報錯
                onSource(v)
                continue
            }
            let keys = Array.isArray(v) ? null : Object.keys(v)
            let n = keys ? keys.length : v.length
            for (let i = 0; i < n; i++) {
                let d = Object.getOwnPropertyDescriptor(v, keys ? keys[i] : i)
                let c = d && d.value
                if (c && typeof c === 'object' && !seen.has(c)) {
                    seen.add(c)
                    todo.push(c)
                }
            }
        }
        catch (err) {}
    }
}
// 釋放value內之來源串流, 其內之Promise則於其解析出值後釋放: 供輸出未完成即結束時, 處理尚未取用之值
function releaseValue(value, seen) {
    eachSource(value, seen, releaseSource, function (p) {
        releasePromise(p, seen)
    })
}
function releasePromise(p, seen) {
    onNativePromise(p, function (value) {
        releaseValue(value, seen)
    })
}
let JsonStreamStringify = /** @class */ (function (_super) {
    __extends(JsonStreamStringify, _super)
    // needRoot為是否於根值(含Promise解析出者)沒有JSON可送出(undefined、函數、Symbol)時失敗, 預設false為無輸出而正常結束
    function JsonStreamStringify(value, replacer, spaces, cycle, needRoot) {
        if (cycle === undefined) {
            cycle = false
        }
        let _this = _super.call(this) || this
        _this.cycle = cycle
        _this.needRoot = needRoot === true
        _this.stack = []
        _this.depth = 0
        _this.pushCalled = false
        _this.end = false
        _this.stopped = false // 是否已收尾(成功、失敗或被銷毀), 之後不再取用資料與送出
        _this.sources = new Map() // 已登記之來源串流及其error監聽器
        _this.promises = new Set() // 尚未輪到之原生Promise, 未完成即結束時據以釋放其解析出之來源串流
        _this.seen = new WeakSet() // 已走訪而登記過其內來源串流之物件
        _this.cancelWait = null // 解除目前對來源串流之等待
        _this.isReading = false
        _this.readMore = false
        let spaceType = typeof spaces
        if (spaceType === 'string' || spaceType === 'number') {
            _this.gap = Number.isFinite(spaces) ? ' '.repeat(spaces) : spaces
        }
        Object.assign(_this, {
            visited: cycle ? new WeakMap() : new WeakSet(),
            replacerFunction: replacer instanceof Function && replacer,
            replacerArray: Array.isArray(replacer) && replacer
        })
        if (replacer instanceof Function) {
            _this.replacerFunction = replacer
        }
        if (Array.isArray(replacer)) {
            _this.replacerArray = replacer
        }
        try {
            _this.addToStack(value)
        }
        catch (err) {
            // 根值即失敗(如toJSON拋錯)者同步拋出, 先釋放已登記之來源串流; 以假值拋錯者同fail
            _this.destroy()
            throw err || new Error(MSG_DATA)
        }
        return _this
    }
    // 瀏覽器端之stream polyfill沒有destroy, 以同行為之函數補上
    if (typeof _super.prototype.destroy !== 'function') {
        JsonStreamStringify.prototype.destroy = destroyStream
    }
    // 銷毀後不再發出已緩衝之資料與end(Node內建者仍會發出), 只餘error與close
    JsonStreamStringify.prototype.emit = function (ev) {
        if (this.destroyed && (ev === 'data' || ev === 'end' || ev === 'readable')) {
            return false
        }
        return _super.prototype.emit.apply(this, arguments)
    }
    // 登記value內之來源串流: 任一者出錯(含尚未輪到者, 登記時已不可讀或已被讀走一部分者)即整體失敗; 回傳是否可繼續(未收尾)
    JsonStreamStringify.prototype.watchSources = function (value) {
        let _this = this
        if (this.stopped) {
            return false // 取得value時(存取器、replacer、toJSON內)輸出已被銷毀
        }
        let err = null
        eachSource(value, this.seen, function (src) {
            _this.watchSource(src)
            if (src !== value) { // value本身為來源者即將讀取, 由addToStack檢查(根值須同步拋錯)
                err = getUnreadError(src) || err // 走訪次序與資料相反, 故最後得者為資料中之最前者
            }
        }, function (p) {
            _this.promises.add(p)
        })
        if (err) { // 走訪完才失敗, 使其他來源皆已登記而一併釋放
            this.fail(err)
        }
        return !this.stopped
    }
    JsonStreamStringify.prototype.watchSource = function (src) {
        let _this = this
        if (this.sources.has(src)) {
            return
        }
        let onError = function (err) {
            _this.fail(err)
        }
        src.on('error', onError)
        this.sources.set(src, onError)
    }
    // 失敗之唯一出口: 發一次error後結束; 以假值拋錯或拒絕者(如Promise.reject())改以固定訊息之Error回報, 否則destroy不發error
    JsonStreamStringify.prototype.fail = function (err) {
        if (this.stopped) {
            return
        }
        this.destroy(err || new Error(MSG_DATA))
    }
    // 收尾: 移除於來源串流所加之監聽器, 未讀完而結束者一併釋放來源串流, 並放開資料
    JsonStreamStringify.prototype.release = function () {
        let done = this.end
        let seen = this.seen
        this.stopped = true
        if (this.cancelWait) {
            this.cancelWait()
        }
        this.sources.forEach(function (onError, src) {
            src.removeListener('error', onError)
            if (!done) {
                releaseSource(src)
            }
        })
        this.sources.clear()
        if (!done) {
            this.promises.forEach(function (p) {
                releasePromise(p, seen)
            })
        }
        this.promises.clear()
        this.stack = []
    }
    // tslint:disable-next-line:function-name
    JsonStreamStringify.prototype._destroy = function (err, cb) {
        this.release()
        cb(err)
    }
    // 等待來源串流有資料、送完或關閉; 等待前先確認其仍可讀, 否則不會再有事件而永久懸置
    JsonStreamStringify.prototype.waitSource = function (src) {
        let _this = this
        let err = getSourceError(src)
        if (err) {
            throw err
        }
        return new Promise(function (resolve) {
            let evs = ['readable', 'end', 'close']
            let fin = function () {
                evs.forEach(function (ev) {
                    src.removeListener(ev, fin)
                })
                _this.cancelWait = null
                resolve()
            }
            evs.forEach(function (ev) {
                src.once(ev, fin)
            })
            _this.cancelWait = fin
        })
    }
    JsonStreamStringify.prototype.cycler = function (key, value) {
        let existingPath = this.visited.get(value)
        if (existingPath) {
            return {
                $ref: existingPath
            }
        }
        let path = this.path()
        if (key !== undefined) {
            path.push(key)
        }
        path = path.map(function (v) {
            return '[' + (Number.isInteger(v) ? v : quoteString(v)) + ']'
        })
        this.visited.set(value, path.length ? '$' + path.join('') : '$')
        return value
    }
    JsonStreamStringify.prototype.addToStack = function (value, key, index, parent) {
        if (!this.watchSources(value)) {
            return undefined
        }
        let realValue = value
        if (this.replacerFunction) {
            realValue = this.replacerFunction(key || index, realValue, this)
            if (!this.watchSources(realValue)) {
                return undefined
            }
        }
        let t = typeof realValue // 同JSON.stringify, 只有物件、函數與BigInt(含0n)取toJSON, 且只讀一次
        if ((t === 'object' && realValue !== null) || t === 'function' || t === 'bigint') {
            let toJSON = realValue.toJSON
            if (toJSON instanceof Function) {
                // toJSON接收鍵名: 物件成員為該成員之鍵, 陣列元素為索引字串, 根值為空字串
                realValue = toJSON.call(realValue, key !== undefined ? key : (index !== undefined ? String(index) : ''))
                if (!this.watchSources(realValue)) {
                    return undefined
                }
            }
        }
        // 同JSON.stringify, Number/String/Boolean包裝物件取其原始值(原版會視為物件而輸出{}或{"0":"a"})
        if (realValue instanceof Number) {
            realValue = Number(realValue)
        }
        else if (realValue instanceof String) {
            realValue = String(realValue)
        }
        else if (realValue instanceof Boolean) {
            realValue = Boolean.prototype.valueOf.call(realValue)
        }
        else if (typeof BigInt === 'function' && realValue instanceof BigInt) {
            realValue = BigInt.prototype.valueOf.call(realValue) // 其後同BigInt原始值而失敗
        }
        if (realValue instanceof Function || typeof realValue === 'symbol') {
            realValue = undefined
        }
        if (key !== undefined && this.replacerArray) {
            if (!this.replacerArray.includes(key)) {
                realValue = undefined
            }
        }
        if (realValue === undefined && this.needRoot && this.stack.length === 0) {
            throw new Error(MSG_DATA)
        }
        let type = getType(realValue)
        if (((parent && parent.type === Types.Array) ? true : realValue !== undefined) && type !== Types.Promise) {
            if (parent && !parent.first) {
                this._push(',')
            }
            if (parent) {
                parent.first = false
            }
        }
        // 物件成員以key !== undefined判斷(原版以真假值判斷, 空字串鍵會漏輸出鍵名而產生非法JSON)
        if (realValue !== undefined && type !== Types.Promise && key !== undefined) {
            if (this.gap) {
                this._push('\n' + this.gap.repeat(this.depth) + '"' + escapeString(key) + '": ')
            }
            else {
                this._push('"' + escapeString(key) + '":')
            }
        }
        if (type !== Types.Primitive) {
            if (this.cycle) {
                // run cycler
                realValue = this.cycler(key || index, realValue)
                type = getType(realValue)
            }
            else {
                // check for circular structure
                if (this.visited.has(realValue)) {
                    throw Object.assign(new Error('Converting circular structure to JSON'), {
                        realValue: realValue,
                        key: key || index
                    })
                }
                this.visited.add(realValue)
            }
        }
        if (!key && index > -1 && this.depth && this.gap) {
            this._push('\n' + this.gap.repeat(this.depth))
        }
        let open = stackItemOpen[type]
        if (open) {
            this._push(open)
        }
        if (this.stopped) {
            return undefined // 上列任一次送出時(data處理函數內)輸出已被銷毀: 不再取用資料, 不再放回堆疊
        }
        let obj = {
            key: key,
            index: index,
            type: type,
            parent: parent,
            value: realValue,
            first: true
        }
        if (type === Types.Object) {
            this.depth += 1
            obj.unread = Object.keys(realValue)
            obj.next = 0 // 下一個鍵之索引, 不以shift取鍵(每次搬移其餘之鍵, 耗時隨鍵數平方成長)
            obj.isEmpty = !obj.unread.length
        }
        else if (type === Types.Array) {
            this.depth += 1
            obj.unread = realValue.length
            obj.arrayLength = obj.unread
            obj.isEmpty = !obj.unread
        }
        else if (type === Types.ReadableString || type === Types.ReadableObject) {
            this.depth += 1
            let err = getUnreadError(realValue) || (isFlowing(realValue) ? getFlowingError() : null)
            if (err) {
                throw err
            }
            this.watchSource(realValue)
            obj.readCount = 0
        }
        this.stack.push(obj) // 堆疊之頂端為陣列尾端
        return obj
    }
    JsonStreamStringify.prototype.removeFromStack = function (item) {
        let type = item.type
        let isObject = type === Types.Object || type === Types.Array || type === Types.ReadableString || type === Types.ReadableObject
        if (type !== Types.Primitive) {
            if (!this.cycle) {
                this.visited['delete'](item.value)
            }
            if (isObject) {
                this.depth -= 1
            }
        }
        let end = stackItemEnd[type]
        if (isObject && !item.isEmpty && this.gap) {
            this._push('\n' + this.gap.repeat(this.depth))
        }
        if (end) {
            this._push(end)
        }
        this.stack.pop() // item必為頂端
    }
    // tslint:disable-next-line:function-name
    JsonStreamStringify.prototype._push = function (data) {
        if (this.stopped) {
            return
        }
        this.pushCalled = true
        this.push(data)
    }
    JsonStreamStringify.prototype.processReadableObject = function (current) {
        if (isEnded(current.value)) {
            this.removeFromStack(current)
            return undefined
        }
        let value = current.value.read()
        if (value === null) {
            return this.waitSource(current.value)
        }
        if (!current.first) {
            this._push(',')
        }
        current.first = false
        this.addToStack(value, undefined, current.readCount)
        current.readCount += 1
        return undefined
    }
    JsonStreamStringify.prototype.processObject = function (current) {
        // when no keys left, remove obj from stack
        if (current.next >= current.unread.length) {
            this.removeFromStack(current)
            return
        }
        let key = current.unread[current.next]
        current.next += 1
        let value = current.value[key]
        this.addToStack(value, key, undefined, current)
    }
    JsonStreamStringify.prototype.processArray = function (current) {
        let key = current.unread
        if (!key) {
            this.removeFromStack(current)
            return
        }
        let index = current.arrayLength - key
        let value = current.value[index]
        current.unread -= 1
        this.addToStack(value, undefined, index, current)
    }
    JsonStreamStringify.prototype.processPrimitive = function (current) {
        if (current.value !== undefined) {
            let type = typeof current.value
            let value
            switch (type) {
            case 'string':
                value = quoteString(current.value)
                break
            case 'number':
                value = Number.isFinite(current.value) ? String(current.value) : 'null'
                break
            case 'boolean':
                value = String(current.value)
                break
            case 'object':
                if (!current.value) {
                    value = 'null'
                }
                break
            default:
                // This should never happen, I can't imagine a situation where this executes.
                // If you find a way, please open a ticket or PR
                throw Object.assign(new Error('Unknown type "' + type + '". Please file an issue!'), {
                    value: current.value
                })
            }
            this._push(value)
        }
        else {
            let parent = this.stack[this.stack.length - 2]
            if (parent && (parent.type === Types.Array || parent.type === Types.ReadableObject)) {
                this._push('null')
            }
            else {
                current.addSeparatorAfterEnd = false
            }
        }
        this.removeFromStack(current)
    }
    JsonStreamStringify.prototype.processReadableString = function (current) {
        // 以StringDecoder解碼各塊: 多位元組字元被切在兩塊之間時暫存其前半, 與下一塊合併解碼(原版各塊獨立toString, 被切開之字元成為U+FFFD)
        if (!current.decoder) {
            current.decoder = new StringDecoder('utf8')
        }
        if (isEnded(current.value)) {
            let rest = current.decoder.end()
            if (rest) {
                this._push(escapeString(rest))
            }
            this.removeFromStack(current)
            return undefined
        }
        let value = current.value.read()
        if (value === null) {
            return this.waitSource(current.value)
        }
        let text = current.decoder.write(value)
        if (text) {
            this._push(escapeString(text))
        }
        return undefined
    }
    JsonStreamStringify.prototype.processPromise = function (current) {
        let _this = this
        this.promises['delete'](current.value)
        // 以Promise.resolve等待, thenable之then不須回傳Promise, 解析為另一thenable者亦等待之
        return Promise.resolve(current.value).then(function (value) {
            if (_this.stopped) {
                releaseValue(value, _this.seen) // 等待期間輸出已結束
                return
            }
            _this.removeFromStack(current)
            _this.addToStack(value, current.key, current.index, current.parent)
        })
    }
    JsonStreamStringify.prototype.processStackTopItem = function () {
        let _this = this
        let current = this.stack[this.stack.length - 1]
        if (!current) {
            return Promise.resolve()
        }
        let out
        try {
            out = this[processFunctionLookupTable[current.type]](current)
        }
        catch (err) {
            return Promise.reject(err)
        }
        return Promise.resolve(out)
            .then(function () {
                if (!_this.stopped && _this.stack.length === 0) {
                    _this.end = true
                    _this._push(null)
                    _this.release()
                }
            })
    }
    // tslint:disable-next-line:function-name
    JsonStreamStringify.prototype.__read = function () {
        let _this = this
        if (this.stopped) {
            return undefined
        }
        if (this.isReading) {
            this.readMore = true
            return undefined
        }
        this.isReading = true
        // we must continue to read while push has not been called
        this.readMore = false
        return this.processStackTopItem()
            .then(function () {
                let readAgain = !_this.stopped && (_this.readMore || !_this.pushCalled)
                if (readAgain) {
                    setImmediate(function () {
                        _this.isReading = false
                        _this.__read()
                    })
                }
                else {
                    _this.isReading = false
                }
            })['catch'](function (err) {
                _this.fail(err)
            })
    }
    // tslint:disable-next-line:function-name
    JsonStreamStringify.prototype._read = function () {
        this.pushCalled = false
        this.__read()
    }
    JsonStreamStringify.prototype.path = function () {
        return this.stack.map(function (_a) {
            let key = _a.key; let index = _a.index
            return key || index
        }).filter(function (v) {
            return v || v > -1
        })
    }
    return JsonStreamStringify
}(Readable))

export default JsonStreamStringify
