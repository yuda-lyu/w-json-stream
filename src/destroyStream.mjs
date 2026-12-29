import { setImmediate } from 'timers'


/**
 * 銷毀串流, 供沒有內建destroy之串流實作(瀏覽器端之stream polyfill)掛為方法使用, 行為比照Node內建之destroy: 只生效一次, 有錯誤則發一次error, 最後發close
 *
 * @param {Error} [err] 輸入錯誤物件, 未給代表非因錯誤而銷毀
 * @returns {Object} 回傳串流本身
 */
function destroyStream(err) {
    let self = this
    if (self.destroyed) {
        return self
    }
    self.destroyed = true
    self._destroy(err || null, function (e) {
        setImmediate(function () {
            if (e) {
                self.emit('error', e)
            }
            self.emit('close')
        })
    })
    return self
}


export default destroyStream
