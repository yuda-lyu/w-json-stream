//fork from: https://github.com/dominictarr/through/blob/master/index.js
import Stream from 'stream'
import process from 'process'


// through
//
// a stream that does nothing but re-emit the input.
// useful for aggregating a series of changing but not ending streams into one stream)

// exports = module.exports = through
// through.through = through

//create a readable writable stream.

function through(write, end, opts) {
    write = write || function (data) {
        this.queue(data)
    }
    end = end || function () {
        this.queue(null)
    }

    let ended = false; let destroyed = false; let buffer = []; let _ended = false
    let head = 0 //buffer中下一筆之索引, 不以shift取出(每次搬移其餘各筆, 暫停期間累積多筆時耗時隨筆數平方成長)
    let stream = new Stream()
    stream.readable = stream.writable = true
    stream.paused = false

    //  stream.autoPause   = !(opts && opts.autoPause   === false)
    stream.autoDestroy = !(opts && opts.autoDestroy === false)
    stream.destroyed = false

    //callback, write與end之回呼: 皆於呼叫後才以null或Error呼叫一次, 同Node之介面
    function callback(cb, err) {
        if (typeof cb === 'function') {
            process.nextTick(cb, err || null)
        }
    }
    function ignored() {
        return new Error('stream has ended or was destroyed: the input is ignored')
    }

    //參數同Node之write(data[, encoding][, cb]), encoding不使用; 銷毀後不處理. write函數回傳Error者交予回呼
    stream.write = function (data, encoding, cb) {
        cb = typeof encoding === 'function' ? encoding : cb
        let err = destroyed ? null : write.call(this, data)
        callback(cb, err || (stream.writable ? null : ignored()))
        return !stream.paused
    }

    function drain() {
        while (head < buffer.length && !stream.paused) {
            let data = buffer[head]
            head++
            if (head >= buffer.length || head >= 1024) { //已取出者定量移除, 不長期保留
                buffer = buffer.slice(head)
                head = 0
            }
            if (data === null) {
                return stream.emit('end')
            }
            else {
                stream.emit('data', data)
            }
        }
    }

    stream.queue = stream.push = function (data) {
        if (_ended || destroyed) return stream
        if (data === null) _ended = true
        buffer.push(data)
        drain()
        return stream
    }

    //this will be registered as the first 'end' listener
    //must call destroy next tick, to make sure we're after any
    //stream piped from here.
    //this is only a problem if end is not emitted synchronously.
    //a nicer way to do this is to make sure this is the last listener for 'end'

    stream.on('end', function () {
        stream.readable = false
        if (!stream.writable && stream.autoDestroy) {
            process.nextTick(function () {
                stream.destroy()
            })
        }
    })

    function _end () {
        stream.writable = false
        let err = end.call(stream)
        if (!stream.readable && stream.autoDestroy) {
            stream.destroy()
        }
        return err
    }

    //參數同Node之end([data][, encoding][, cb]), data為undefined或null者視為未給
    stream.end = function (data, encoding, cb) {
        if (typeof data === 'function') {
            cb = data
            data = null
        }
        else if (typeof encoding === 'function') {
            cb = encoding
        }
        if (ended) {
            callback(cb, ignored())
            return
        }
        ended = true
        if (data !== undefined && data !== null) stream.write(data)
        callback(cb, _end()) // will emit or queue
        return stream
    }

    stream.destroy = function () {
        if (destroyed) return
        destroyed = stream.destroyed = true
        ended = true
        buffer.length = head = 0
        stream.writable = stream.readable = false
        stream.emit('close')
        return stream
    }

    stream.pause = function () {
        if (stream.paused) return
        stream.paused = true
        return stream
    }

    stream.resume = function () {
        if (stream.paused) {
            stream.paused = false
            stream.emit('resume')
        }
        drain()
        //may have become paused again,
        //as drain emits 'data'.
        if (!stream.paused) {
            stream.emit('drain')
        }
        return stream
    }
    return stream
}

//add self
through.through = through

export default through
