//fork from: https://github.com/sindresorhus/into-stream/blob/main/index.js
// import from2 from 'from2'
import from2 from './from2.mjs' //將readable-stream改為stream, 避免重複減少打包體積
import { Buffer } from 'buffer'
import { setImmediate } from 'timers'
import isPromise from 'wsemi/src/ispm.mjs'


function intoStream(input) {
    if (Array.isArray(input)) {
        input = input.slice()
    }

    let promise
    let iterator
    let asyncIterator

    prepare(input)

    function prepare(value) {
        input = value

        if (
            input instanceof ArrayBuffer ||
            (ArrayBuffer.isView(input) && !Buffer.isBuffer(input))
        ) {
            input = Buffer.from(input)
        }

        promise = isPromise(input) ? input : null

        // We don't iterate on strings and buffers since slicing them is ~7x faster
        const shouldIterate = !promise && input[Symbol.iterator] && typeof input !== 'string' && !Buffer.isBuffer(input)
        iterator = shouldIterate ? input[Symbol.iterator]() : null

        const shouldAsyncIterate = !promise && input[Symbol.asyncIterator]
        asyncIterator = shouldAsyncIterate ? input[Symbol.asyncIterator]() : null
    }

    return from2(function reader(size, callback) {
        if (promise) {
            (async () => {
                try {
                    await prepare(await promise)
                    reader.call(this, size, callback)
                }
                catch (error) {
                    callback(error)
                }
            })()

            return
        }

        if (iterator) {
            const object = iterator.next()
            setImmediate(callback, null, object.done ? null : object.value)
            return
        }

        if (asyncIterator) {
            (async () => {
                try {
                    const object = await asyncIterator.next()
                    setImmediate(callback, null, object.done ? null : object.value)
                }
                catch (error) {
                    setImmediate(callback, error)
                }
            })()

            return
        }

        if (input.length === 0) {
            setImmediate(callback, null, null)
            return
        }

        //輸入為字串時, 分塊邊界不得落在UTF-16代理對(surrogate pair)之中間: 切開之半個代理對於轉為UTF-8位元組時會變成U+FFFD而使字元損壞,
        //故若塊尾為高代理且下一碼為低代理, 則該塊少取一碼(size為1時多取一碼), 使代理對整組落入同一塊. 僅以UTF-16碼元運算, Node與瀏覽器(含web worker)皆適用, 不依賴TextEncoder
        let n = size
        if (typeof input === 'string') {
            //size不在1至input.length之間(含非數字)時hi或lo取不到碼元(NaN, 或與另一碼元為同一碼元), 下列比較不成立而不調整
            const hi = input.charCodeAt(n - 1)
            const lo = input.charCodeAt(n)
            if ((hi & 0xFC00) === 0xD800 && (lo & 0xFC00) === 0xDC00) { //高代理為0xD800至0xDBFF, 低代理為0xDC00至0xDFFF
                n = n > 1 ? n - 1 : 2
            }
        }

        const chunk = input.slice(0, n)
        input = input.slice(n)

        setImmediate(callback, null, chunk)
    })
}

intoStream.object = input => {
    if (Array.isArray(input)) {
        input = input.slice()
    }

    let promise
    let iterator
    let asyncIterator

    prepare(input)

    function prepare(value) {
        input = value
        promise = isPromise(input) ? input : null
        iterator = !promise && input[Symbol.iterator] ? input[Symbol.iterator]() : null
        asyncIterator = !promise && input[Symbol.asyncIterator] ? input[Symbol.asyncIterator]() : null
    }

    return from2.obj(function reader(size, callback) {
        if (promise) {
            (async () => {
                try {
                    await prepare(await promise)
                    reader.call(this, size, callback)
                }
                catch (error) {
                    callback(error)
                }
            })()

            return
        }

        if (iterator) {
            const object = iterator.next()
            setImmediate(callback, null, object.done ? null : object.value)
            return
        }

        if (asyncIterator) {
            (async () => {
                try {
                    const object = await asyncIterator.next()
                    setImmediate(callback, null, object.done ? null : object.value)
                }
                catch (error) {
                    setImmediate(callback, error)
                }
            })()

            return
        }

        this.push(input)

        setImmediate(callback, null, null)
    })
}

export default intoStream
