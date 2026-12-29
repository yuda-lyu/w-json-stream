// 測試輔助: 於獨立行程內(先依引數定義原始值原型之toJSON)與JSON.stringify逐值比對, 結果以一列JSON輸出
// 用法: node primitiveToJson.mjs <none|bigint|all>
import json from '../../src/WJsonStream.mjs'
import { viaCreateStringifyStream } from './parity.mjs'


let mode = process.argv[2]
let ps = { none: [], bigint: [BigInt], all: [BigInt, String, Number, Boolean] }[mode]
for (let p of ps) {
    // eslint-disable-next-line no-extend-native
    Object.defineProperty(p.prototype, 'toJSON', {
        configurable: true,
        value: function(key) {
            'use strict'
            return typeof this + ':' + String(this) + ':' + key
        }
    })
}

let ref = (v) => {
    try {
        return JSON.stringify(v)
    }
    catch {
        return 'THREW'
    }
}
let cases = 0
let diffs = []
for (let v of [0n, 5n, '', 'a', 0, 1, false, true]) {
    for (let [name, w] of [['root', v], ['member', { k: v }], ['item', [v, v]]]) {
        cases++
        let want = ref(w)
        let a = await json.stringifyByStream(w).catch(() => 'THREW')
        let r = await viaCreateStringifyStream(json, w)
        let b = r.threw ? 'THREW' : r.text
        let c = await json.stringify(w).catch(() => 'THREW')
        if (a !== want || b !== want || c !== want) diffs.push([name, typeof v + String(v), want, a, b, c])
    }
}
process.stdout.write(JSON.stringify({ mode, cases, diffs }))
