import assert from 'assert/strict'
import fs from 'fs'
import { builtinModules } from 'module'
import { Readable } from 'stream'
import { fileURLToPath } from 'url'
import from2 from '../src/from2.mjs'


let root = fileURLToPath(new URL('../', import.meta.url))

//取原始碼之匯入來源(靜態匯入、轉出、動態匯入與require), 先去除註解列
function getImports(code) {
    let lines = code.split(/\r?\n/).filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
    let out = []
    for (let m of lines.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"]([^'"]+)['"]/g)) out.push(m[1])
    return out
}


//規則帳本R10: src之匯入須為相對路徑、Node內建模組、或package.json之dependencies(只裝正式相依時即可匯入src)
describe('unit-src-imports', function() {

    it('should import only relative files, node builtins and declared dependencies from src', function() {
        let deps = Object.keys(JSON.parse(fs.readFileSync(root + 'package.json', 'utf8')).dependencies)
        let bads = []
        let n = 0
        for (let f of fs.readdirSync(root + 'src').filter((v) => v.endsWith('.mjs'))) {
            for (let s of getImports(fs.readFileSync(root + 'src/' + f, 'utf8'))) {
                n++
                if (s.startsWith('./') && fs.existsSync(root + 'src/' + s.slice(2))) continue
                if (builtinModules.includes(s.replace(/^node:/, ''))) continue
                if (deps.some((d) => s === d || s.startsWith(d + '/'))) continue
                bads.push(f + ': ' + s)
            }
        }
        assert.ok(n > 15, `n=${n}`)
        assert.deepEqual(bads, [])
    })

    //from2之建構函數繼承Readable, 有無new皆可呼叫(改寫其繼承方式時不可改變)
    it('should create readable instances from from2.ctor with or without new', async function() {
        let list = ['a', 'b', null]
        let Class = from2.ctor((size, cb) => cb(null, list.shift()))
        assert.ok(new Class() instanceof Readable)
        let s = Class()
        assert.ok(s instanceof Class && s instanceof Readable)
        assert.equal(await new Promise((resolve, reject) => {
            let t = ''
            s.on('data', (c) => {
                t += c
            })
            s.on('error', reject)
            s.on('end', () => resolve(t))
        }), 'ab')
    })

    //陣列來源依序送出, 不逐筆搬移陣列, 不改動傳入之陣列; 遇Error元素則發error
    it('should read an array source in order without shifting arrays when from2.obj', async function() {
        let N = 3000
        let list = Array.from({ length: N }, (_, i) => ({ i }))
        let shift = Array.prototype.shift
        let nShift = 0
        let got = []
        // eslint-disable-next-line no-extend-native
        Array.prototype.shift = function() {
            if (this.length > 100) nShift++
            return shift.apply(this)
        }
        try {
            await new Promise((resolve, reject) => {
                from2.obj(list).on('data', (d) => got.push(d.i)).on('error', reject).on('end', resolve)
            })
        }
        finally {
            // eslint-disable-next-line no-extend-native
            Array.prototype.shift = shift
        }
        assert.equal(got.length, N)
        assert.ok(got.every((v, i) => v === i))
        assert.deepEqual([nShift, list.length], [0, N])
        let msg = await new Promise((resolve) => from2.obj([1, new Error('item')]).on('data', () => {}).on('error', (e) => resolve(e.message)))
        assert.equal(msg, 'item')
    })

    //瀏覽器沒有這些全域變數, 使用者須自對應之內建模組匯入, 建置時才會帶入其polyfill
    it('should import node globals instead of relying on them', function() {
        let bads = []
        let n = 0
        for (let f of fs.readdirSync(root + 'src').filter((v) => v.endsWith('.mjs'))) {
            let code = fs.readFileSync(root + 'src/' + f, 'utf8').split(/\r?\n/).filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).map((l) => l.replace(/\/\/.*$/, '')).join('\n')
            let body = code.split('\n').filter((l) => !/^import /.test(l)).join('\n')
            for (let g of ['process', 'Buffer', 'setImmediate', 'global']) {
                if (!new RegExp(`(^|[^.\\w'])${g}\\b(?!\\s*:)`, 'm').test(body)) continue
                n++
                if (!new RegExp(`^import .*\\b${g}\\b.* from `, 'm').test(code)) bads.push(f + ': ' + g)
            }
        }
        assert.ok(n >= 5, `n=${n}`)
        assert.deepEqual(bads, [])
    })

    it('should find every import form (self check)', function() {
        let code = 'import a from \'a\'\nimport \'b\'\nexport { c } from "c"\nlet d = await import(\'d\')\nlet e = require(\'e\')\n// import f from \'f\'\nimport {\n g } from \'g\''
        assert.deepEqual(getImports(code), ['a', 'b', 'c', 'd', 'e', 'g'])
    })

})
