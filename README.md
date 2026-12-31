# w-json-stream
A tool for JSON parse and stringify by stream and web worker.

![language](https://img.shields.io/badge/language-JavaScript-orange.svg) 
[![npm version](http://img.shields.io/npm/v/w-json-stream.svg?style=flat)](https://npmjs.org/package/w-json-stream) 
[![license](https://img.shields.io/npm/l/w-json-stream.svg?style=flat)](https://npmjs.org/package/w-json-stream) 
[![npm download](https://img.shields.io/npm/dt/w-json-stream.svg)](https://npmjs.org/package/w-json-stream) 
[![npm download](https://img.shields.io/npm/dm/w-json-stream.svg)](https://npmjs.org/package/w-json-stream)
[![jsdelivr download](https://img.shields.io/jsdelivr/npm/hm/w-json-stream.svg)](https://www.jsdelivr.com/package/npm/w-json-stream)

## 定位
JSON解析與序列化工具,含串流與Web Worker版本

## 何時用 / 不適用
- 適用:解析或產生大型 JSON,需以串流分段處理(`createParseStream`、`createStringifyStream`)
- 適用:要以 Promise 方式解析與序列化 JSON,或在瀏覽器以 Web Worker 版本執行(該版本只提供 `parse`、`stringify`)
- 不適用:要求行為與 `JSON.parse`、`JSON.stringify` 完全一致者(差異見〈Differences from JSON.parse and JSON.stringify〉)
- 不適用:CSV 資料請用 `w-data-csv`

## API 一覽
<!-- wpt:api:start files=WJsonStream.mjs,intoStream.mjs,JsonStreamStringify.mjs,through.mjs -->

| 名稱 | 參數 | 說明 |
| --- | --- | --- |
| WJsonStream.parse | str | Promise化的JSON.parse |
| WJsonStream.parseByStream | str | 以stream為基底的JSON.parse |
| WJsonStream.createParseStream | [filter], [opt], [opt.withKey], [opt.debug], [opt.funLog] | JSON反序列化的stream |
| WJsonStream.stringify | data | Promise化的JSON.stringify |
| WJsonStream.stringifyByStream | data | 以stream為基底的JSON.stringify |
| WJsonStream.createStringifyStream | data | JSON序列化的stream |

<!-- wpt:api:end -->

## Statement

This project is based on modifications and integrations of the following open-source projects:

- Forked from [into-stream](https://github.com/sindresorhus/into-stream) by sindresorhus
- Forked from [from2](https://github.com/hughsk/from2) by hughsk
- Forked from [JSONStream](https://github.com/dominictarr/JSONStream) by dominictarr
- Forked from [through](https://github.com/dominictarr/through) by dominictarr
- Forked from [json-stream-stringify](https://github.com/Faleij/json-stream-stringify) by Faleij

The original projects are licensed under the MIT License, and this project is also distributed under the MIT License.

Special thanks to the original authors for their outstanding contributions — without their work, this project would not exist. 🙏

## Differences from JSON.parse and JSON.stringify

These differences are kept on purpose (they come from streaming or from the underlying parser):

- `stringify` and `stringifyByStream`: a top-level value for which `JSON.stringify` gives `undefined` (`undefined`, a Symbol, or a function without `toJSON`) gives `''`; for `stringifyByStream` also a top-level Promise that gives such a value. A top-level function that has a `toJSON` is written as the result of that method, the same as `JSON.stringify`.
- `stringify` and `stringifyByStream` accept and refuse the same values: both **reject** when the value can not be serialized (circular reference, `BigInt`, a `toJSON` or getter that throws). `stringify` rejects with a fixed message and keeps the reason in `cause`; `stringifyByStream` rejects with the reason itself, or with that fixed message when the reason is a falsy value such as `undefined`.
- `stringifyByStream` and `createStringifyStream`: a value that is a Promise (or any thenable), including the value returned by the `toJSON` of any value, is awaited, and a Readable stream value is read into the output (see [Readable streams inside the data](#readable-streams-inside-the-data)); there is no recursion depth limit. Wrapper objects (`Number`, `String`, `Boolean`, `BigInt`) or `toJSON` methods that come from another realm (such as an iframe) are not recognized.
- `createStringifyStream` accepts the same input as `stringify`, except that a value for which `JSON.stringify` would give `undefined` fails with `invalid data: must be serializable to JSON`, because a stream has no JSON to send then. A failure of the top-level value that is known at the call is **thrown** (no JSON to send, a `toJSON` that throws, a Readable stream that can not be read). Every later failure is an `error` event followed by `close`, including a top-level Promise that rejects or gives `undefined`, a function or a Symbol.
- `parseByStream`: an integer literal made only of digits that a number can not represent exactly (such as `12345678901234567890` or `9007199254740993`) is returned as a **string** (a property of the underlying `jsonparse`, it keeps big ids intact), while `parse` returns a number.
- `parseByStream` hands the text to `JSON.parse` (no streaming) when it contains a lone surrogate, a surrogate escape (U+D800 to U+DFFF), a `\u` escape with fewer than 4 hex digits, or an integer with leading zeros, because the stream parser can not read these exactly. The result is then the same as `parse`, including the fixed message `invalid str: must be a valid JSON text` for invalid JSON, which has no position.
- `createParseStream` is a stream and is more lenient than `parse`: several root values may follow each other (`{"a":1}{"b":2}`), `\u` escapes are not checked for hex digits (a colon is accepted), integers with leading zeros and unrepresentable digit-only integers arrive as strings, and a lone surrogate becomes U+FFFD.
- `createParseStream` skips a selected value that is `null`, because an object mode stream can not send `null` as data. `null` inside a selected object or array is kept. Use `{ withKey: true }` to receive every selected value (see [用法](#用法)).
- Keys give the same result as `JSON.parse` however they are written in the text.

### Readable streams inside the data

`stringifyByStream` and `createStringifyStream` treat the Readable streams found in the data as follows:

- The first failure ends the output: `stringifyByStream` rejects, and the stream of `createStringifyStream` emits `error` once, then `close`, and no `end` or further data. This also applies to a stream that fails, or can not be read any more, before its turn to be read: the output does not wait for the members before it.
- When the top-level value itself is a stream that can not be read, `createStringifyStream` throws at the call, and `stringifyByStream` rejects.
- A stream that has already failed gives its own error. A stream that has ended, was destroyed, was partly read, or is flowing (somebody else is reading it) gives a fixed message, because its data can not be read completely. The stream polyfill in a browser does not tell whether a stream was partly read, so this one case is not detected there.
- When the output fails or is destroyed, the streams in the data that were not read to the end are destroyed too, except the ones that are flowing. This includes the streams that promises in the data give later.
- The listeners added to the streams are removed when the output succeeds, fails or is destroyed.
- After `destroy()` the output stream reads no more data (no `toJSON` or getter is called) and emits only `close`.

## Installation

### Using npm(ES6 module):
```alias
npm i w-json-stream
```

#### Example for samll data:
> **Link:** [[dev source code](https://github.com/yuda-lyu/w-json-stream/blob/master/g-small.mjs)]
```alias

async function testSmall() {

    let obj = {
        a: 123,
        b: 145.67,
        c: 'test中文1',
        d: true,
        f: [11, 'xyz', false, [166, 197, 215]],
        g: {
            ga: 223,
            gb: 245.67,
            gc: 'test中文2',
            gd: [66, 97, 115],
        },
    }
    let arr = [
        {
            a: 123,
            b: 145.67,
            c: 'test中文1',
            d: true,
        },
        {
            f: [11, 'xyz', false, [166, 197, 215]],
            g: {
                ga: 223,
                gb: 245.67,
                gc: 'test中文2',
                gd: [66, 97, 115],
            },
        },
    ]

    let jobj = await json.stringify(obj)
    console.log(jobj)
    // => {"a":123,"b":145.67,"c":"test中文1","d":true,"f":[11,"xyz",false,[166,197,215]],"g":{"ga":223,"gb":245.67,"gc":"test中文2","gd":[66,97,115]}}

    let jarr = await json.stringify(arr)
    console.log(jarr)
    // => [{"a":123,"b":145.67,"c":"test中文1","d":true},{"f":[11,"xyz",false,[166,197,215]],"g":{"ga":223,"gb":245.67,"gc":"test中文2","gd":[66,97,115]}}]

    let robj = await json.parse(jobj)
    console.log(robj)
    // => {
    //     a: 123,
    //     b: 145.67,
    //     c: 'test中文1',
    //     d: true,
    //     f: [ 11, 'xyz', false, [ 166, 197, 215 ] ],
    //     g: { ga: 223, gb: 245.67, gc: 'test中文2', gd: [ 66, 97, 115 ] }
    // }

    let rarr = await json.parse(jarr)
    console.log(rarr)
    // => [
    //     { a: 123, b: 145.67, c: 'test中文1', d: true },
    //     {
    //       f: [ 11, 'xyz', false, [Array] ],
    //       g: { ga: 223, gb: 245.67, gc: 'test中文2', gd: [Array] }
    //     }
    // ]

}
testSmall()
    .catch((err) => {
        console.log(err)
    })

```

#### Example for large data:
> **Link:** [[dev source code](https://github.com/yuda-lyu/w-json-stream/blob/master/g-large.mjs)]
```alias

async function testLarge() {

    let n = 700 //7000, 9000
    let lgRows = []
    for (let i = 1; i <= 1000; i++) {
        lgRows.push([i, 23.4, '567', 'abc', true, false, [], {}, [8, 9.01], { a: 12.34, b: 'xyz', i }])
    }
    let lgArr = []
    for (let i = 1; i <= n; i++) {
        lgArr.push({
            key: 'k' + i,
            value: {
                a: 123,
                b: 145.67,
                c: 'test中文1',
                d: true,
                f: [11, 'xyz', false, [166, 197, 215]],
                g: {
                    ga: 223,
                    gb: 245.67,
                    gc: 'test中文2',
                    gd: [66, 97, 115],
                    ge: JSON.parse(JSON.stringify(lgRows)),
                },
            }
        })
    }

    if (true) {

        try {
            let res = JSON.stringify(lgArr)
            console.log('JSON.stringify(lgArr)', res.length, res.slice(0, 200) + '...')
        }
        catch (err) {
            console.log('JSON.stringify(lgArr) catch', err)
            // n=7000 => catch RangeError: Invalid string length => Out Of Memory
            // n=9000 => FATAL ERROR: MarkCompactCollector: young object promotion failed Allocation failed - JavaScript heap out of memory
        }

    }

    if (true) {

        await json.stringify(lgArr)
            .then((res) => {
                console.log('json.stringify(lgArr) then', res.length, res.slice(0, 200) + '...')
            })
            .catch((err) => {
                console.log('json.stringify(lgArr) catch', err)
                // n=7000 => FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory
            })

    }

}
testLarge()
    .catch((err) => {
        console.log(err)
    })

```

#### Example for stream:
> **Link:** [[dev source code](https://github.com/yuda-lyu/w-json-stream/blob/master/g-stream.mjs)]
```alias

async function testStream() {

    async function testStringify() {
        return new Promise((resolve, reject) => {

            //fp
            let fp = './temp-stringify.json'

            //arr
            let n = 4000 //4000000
            let arr = []
            for (let i = 1; i <= n; i++) {
                arr.push({
                    key: 'k' + i,
                    value: {
                        a: 123,
                        b: 145.67,
                        c: 'test中文1',
                        d: true,
                        f: [11, 'xyz', false, [166, 197, 215]],
                        g: {
                            ga: 223,
                            gb: 245.67,
                            gc: 'test中文2',
                            gd: [66, 97, 115],
                        },
                    }
                })
            }

            //createStringifyStream
            let stringifyStream = json.createStringifyStream(arr)

            //createWriteStream
            let writerStream = fs.createWriteStream(fp)

            // //pipe
            // stringifyStream.pipe(writerStream)

            //stringifyStream onData
            stringifyStream.on('data', function(chunk) {
                writerStream.write(chunk, 'UTF8')
            })

            //stringifyStream onEnd
            stringifyStream.on('end', function() {
                writerStream.end()
            })

            //writerStream onFinish
            writerStream.on('finish', function() {
                console.log('writerStream finish')
                let res = fs.readFileSync(fp, 'utf8')
                fs.unlinkSync(fp)
                console.log('res.length', res.length)
                console.log('res', res.slice(0, 200) + '...')
                resolve()
            })

            //writerStream onError
            writerStream.on('error', function(err) {
                console.log('writerStream error', err)
            })

        })
    }

    async function testStringifys() {
        await testStringify()
        // writerStream finish
        // res.length 646894
        // res [{"key":"k1","value":{"a":123,"b":145.67,"c":"test中文1","d":true,"f":[11,"xyz",false,[166,197,215]],"g":{"ga":223,"gb":245.67,"gc":"test中文2","gd":[66,97,115]}}},{"key":"k2","value":{"a":123,"b":145.67,...
    }

    console.log('testStringify...')
    await testStringifys()
        .catch((err) => {
            console.log(err)
        })

    async function testParse(pre, filter) {
        return new Promise((resolve, reject) => {

            //fp
            let fp = './temp-write.json'

            //arr
            let arr = [
                {
                    key: 'k1',
                    value: {
                        a: 123,
                        b: 145.67,
                        c: 'test中文1',
                        d: true,
                        f: [11, 'xyz', false, [166, 197, 215]],
                        g: {
                            ga: 223,
                            gb: 245.67,
                            gc: 'test中文2',
                            gd: [66, 97, 115],
                        },
                    },
                },
                {
                    child: [
                        { name: 'child:abc', labels: ['child:label-abc'] },
                        { name: 'child:def', labels: ['child:label-def'] },
                        true,
                        false,
                        2020,
                        {
                            name: 'child:xyz',
                            query: {
                                labels: ['child:query:label-xyz']
                            }
                        },
                    ],
                },
                { name: 'abc', labels: ['label-abc'] },
                { name: 'def', labels: ['label-def'] },
                true,
                false,
                -1,
                {
                    name: 'xyz',
                    query: {
                        labels: ['query:label-xyz']
                    }
                },
            ]

            //jarr
            let jarr = JSON.stringify(arr)

            //writeFileSync
            fs.writeFileSync(fp, jarr, 'utf8')

            //createReadStream
            let readerStream = fs.createReadStream(fp)

            //createParseStream
            let parseStream = json.createParseStream(filter)

            //onData
            let res = []
            parseStream.on('data', function(chunk) {
                console.log(pre, 'parseStream data chunk=', chunk)
                res.push(chunk)
            })

            //onEnd
            parseStream.on('end', function() {
                console.log(pre, 'parseStream end res', res)
                fs.unlinkSync(fp)
                resolve()
            })

            //onError
            parseStream.on('error', function(err) {
                console.log(pre, 'parseStream error', err)
            })

            //pipe
            readerStream.pipe(parseStream)

        })
    }

    async function testParses() {

        let filter

        filter = '$*' //default
        console.log('test0', filter)
        await testParse('test0', filter)
        // test0 $*
        // test0 parseStream data chunk= {
        //   value: {
        //     key: 'k1',
        //     value: {
        //       a: 123,
        //       b: 145.67,
        //       c: 'test中文1',
        //       d: true,
        //       f: [Array],
        //       g: [Object]
        //     }
        //   },
        //   key: 0
        // }
        // test0 parseStream data chunk= {
        //   value: { child: [ [Object], [Object], true, false, 2020, [Object] ] },
        //   key: 1
        // }
        // test0 parseStream data chunk= { value: { name: 'abc', labels: [ 'label-abc' ] }, key: 2 }
        // test0 parseStream data chunk= { value: { name: 'def', labels: [ 'label-def' ] }, key: 3 }
        // test0 parseStream data chunk= { value: true, key: 4 }
        // test0 parseStream data chunk= { value: false, key: 5 }
        // test0 parseStream data chunk= { value: -1, key: 6 }
        // test0 parseStream data chunk= { value: { name: 'xyz', query: { labels: [Array] } }, key: 7 }
        // test0 parseStream end res [
        //   { value: { key: 'k1', value: [Object] }, key: 0 },
        //   { value: { child: [Array] }, key: 1 },
        //   { value: { name: 'abc', labels: [Array] }, key: 2 },
        //   { value: { name: 'def', labels: [Array] }, key: 3 },
        //   { value: true, key: 4 },
        //   { value: false, key: 5 },
        //   { value: -1, key: 6 },
        //   { value: { name: 'xyz', query: [Object] }, key: 7 }
        // ]

        filter = '*.labels' //無emit, 只能監聽onData個別處理
        console.log('test1', filter)
        await testParse('test1', filter)
        // test1 *.labels
        // test1 parseStream data chunk= [ 'label-abc' ]
        // test1 parseStream data chunk= [ 'label-def' ]
        // test1 parseStream end res [ [ 'label-abc' ], [ 'label-def' ] ]

        filter = [true, 'labels', { emitPath: true }]
        console.log('test2', filter, 'true=*, 開啟emitPath才能塞回物件取得過濾後結果')
        await testParse('test2', filter)
        // test2 [ true, 'labels', { emitPath: true } ] true=*, 開啟emitPath才能塞回物件取得過濾後結果
        // test2 parseStream data chunk= { value: 'label-abc', path: [ 2, 'labels', 0 ] }
        // test2 parseStream data chunk= { value: 'label-def', path: [ 3, 'labels', 0 ] }
        // test2 parseStream end res [
        //   { value: 'label-abc', path: [ 2, 'labels', 0 ] },
        //   { value: 'label-def', path: [ 3, 'labels', 0 ] }
        // ]

        filter = [{ recurse: true }, 'labels', { emitPath: true }]
        console.log('test3', filter, '開啟recurse代表為任意子節點, 開啟emitPath才能塞回物件取得過濾後結果')
        await testParse('test3', filter)
        // test3 [ { recurse: true }, 'labels', { emitPath: true } ] 開啟recurse代表為任意子節點, 開啟emitPath才能塞回物件取得過濾後結果
        // test3 parseStream data chunk= { value: 'child:label-abc', path: [ 1, 'child', 0, 'labels', 0 ] }
        // test3 parseStream data chunk= { value: 'child:label-def', path: [ 1, 'child', 1, 'labels', 0 ] }
        // test3 parseStream data chunk= {
        // value: 'child:query:label-xyz',
        // path: [ 1, 'child', 5, 'query', 'labels', 0 ]
        // }
        // test3 parseStream data chunk= { value: 'label-abc', path: [ 2, 'labels', 0 ] }
        // test3 parseStream data chunk= { value: 'label-def', path: [ 3, 'labels', 0 ] }
        // test3 parseStream data chunk= { value: 'query:label-xyz', path: [ 7, 'query', 'labels', 0 ] }
        // test3 parseStream end res [
        // { value: 'child:label-abc', path: [ 1, 'child', 0, 'labels', 0 ] },
        // { value: 'child:label-def', path: [ 1, 'child', 1, 'labels', 0 ] },
        // {
        //     value: 'child:query:label-xyz',
        //     path: [ 1, 'child', 5, 'query', 'labels', 0 ]
        // },
        // { value: 'label-abc', path: [ 2, 'labels', 0 ] },
        // { value: 'label-def', path: [ 3, 'labels', 0 ] },
        // { value: 'query:label-xyz', path: [ 7, 'query', 'labels', 0 ] }
        // ]

    }

    console.log('testParse...')
    await testParses()
        .catch((err) => {
            console.log(err)
        })

}
testStream()
    .catch((err) => {
        console.log(err)
    })

```

### In a browser(UMD module):

Add script for w-json-stream.
```alias

<!-- for basic -->
<script src="https://yuda-lyu.github.io/w-json-stream/dist/w-json-stream.umd.js"></script>

<!-- for web workers -->
<script src="https://yuda-lyu.github.io/w-json-stream/dist/w-json-stream.wk.umd.js"></script>

```

> **stringify and parse for small data:** [ex-small.html](https://yuda-lyu.github.io/w-json-stream/examples/ex-small.html) [[source code](https://github.com/yuda-lyu/w-json-stream/blob/master/docs/examples/ex-small.html)]

> **stringifyByStream and parseByStream for small data:** [ex-small-stream.html](https://yuda-lyu.github.io/w-json-stream/examples/ex-small-stream.html) [[source code](https://github.com/yuda-lyu/w-json-stream/blob/master/docs/examples/ex-small-stream.html)]

> **stringify and parse for large data:** [ex-large.html](https://yuda-lyu.github.io/w-json-stream/examples/ex-large.html) [[source code](https://github.com/yuda-lyu/w-json-stream/blob/master/docs/examples/ex-large.html)]

> **createParseStream:** [ex-stream-createParseStream.html](https://yuda-lyu.github.io/w-json-stream/examples/ex-stream-createParseStream.html) [[source code](https://github.com/yuda-lyu/w-json-stream/blob/master/docs/examples/ex-stream-createParseStream.html)] * ReadableStream does not support IE11.

> **createParseStream with filter:** [ex-stream-createParseStreamWithFilter.html](https://yuda-lyu.github.io/w-json-stream/examples/ex-stream-createParseStreamWithFilter.html) [[source code](https://github.com/yuda-lyu/w-json-stream/blob/master/docs/examples/ex-stream-createParseStreamWithFilter.html)]

> **createStringifyStream:** [ex-stream-createStringifyStream.html](https://yuda-lyu.github.io/w-json-stream/examples/ex-stream-createStringifyStream.html) [[source code](https://github.com/yuda-lyu/w-json-stream/blob/master/docs/examples/ex-stream-createStringifyStream.html)] * WritableStream does not support IE11 and Firefox.

> **stringify and parse for large data in web worker:** [ex-large-webworker.html](https://yuda-lyu.github.io/w-json-stream/examples/ex-large-webworker.html) [[source code](https://github.com/yuda-lyu/w-json-stream/blob/master/docs/examples/ex-large-webworker.html)] * WebWorkers(from blob) does not support IE11.
```alias

console.log('WebWorkers(from blob) does not support IE11')

let json = window['w-json-stream']
console.log(json)

console.log('build data...')

let n = 700 //7000, 9000
let lgRows = []
for (let i = 1; i <= 1000; i++) {
    lgRows.push([i, 23.4, '567', 'abc', true, false, [], {}, [8, 9.01], { a: 12.34, b: 'xyz', i }])
}
let carr = ''
let arr = []
for (let i = 1; i <= n; i++) {
    arr.push({
        key: 'k' + i,
        value: {
            a: 123,
            b: 145.67,
            c: 'test中文1',
            d: true,
            f: [11, 'xyz', false, [166, 197, 215]],
            g: {
                ga: 223,
                gb: 245.67,
                gc: 'test中文2',
                gd: [66, 97, 115],
                ge: JSON.parse(JSON.stringify(lgRows)),
            },
        }
    })
}

console.log('build data finish')

let t=0
let timer=setInterval(function(){
    console.log('t',t/10+'(s)')
    t++
    if(t>50){
        clearInterval(timer)
    }
},100)

let pmArr = json.stringify(arr) 
    .then(function(res){
        console.log('json.stringify(arr) then',res)
        carr = res
    })
    .catch(function(err){
        console.log('json.stringify(arr) catch',err)
    })

Promise.all([pmArr])
    .then(function(){

        json.parse(carr) 
            .then(function(r){
                console.log('json.parse(carr) then',r)
            })
            .catch(function(err){
                console.log('json.parse(carr) catch',err)
            })
        
    })
    .catch(function(err){
        console.log(err)
    })

```

## 用法
範例取自 `g-small.mjs`、`g-small-stream.mjs` 之同類呼叫(精簡)。
```alias
import wj from 'w-json-stream'

let data = { a: 1, b: ['x', true, null], c: '中文' }

//Promise版
let s = await wj.stringify(data)
console.log(s)
// => {"a":1,"b":["x",true,null],"c":"中文"}
console.log(await wj.parse(s))
// => { a: 1, b: [ 'x', true, null ], c: '中文' }

//以串流實作之版本, 輸入與輸出仍為整個字串; 分段處理用createParseStream、createStringifyStream
console.log(await wj.stringifyByStream(data) === s)
// => true
console.log((await wj.parseByStream(s)).b)
// => [ 'x', true, null ]

//分段解析, 給withKey為true時每個值以{ key, value }送出, 含null(預設會略過null)
let ps = wj.createParseStream('b.*', { withKey: true })
ps.on('data', (d) => console.log(d))
ps.on('error', (err) => console.log(err.message))
ps.write('{"a":1,"b":["x",tr')
ps.end('ue,null]}')
// => { key: 0, value: 'x' }
// => { key: 1, value: true }
// => { key: 2, value: null }
```

`createParseStream(filter, opt)`:

- `filter`: `undefined` or `null` means `'$*'` (each child of the root, sent as `{ value, key }`). A string is split by `.`; an array holds one element per level: a string (key name, `''` is the empty key), a boolean (`true` is any key), a RegExp, a function or an object. An empty array `[]` selects the root value. Anything else throws. A RegExp is tested from the start of every key, whatever its flags are. A function must give its result directly: one that returns a Promise makes the stream emit `error`.
- `opt.withKey`: `true` sends every selected value as `{ key, value }`, where `value` may be `null` and `key` is the key name or the array index (`undefined` for the root value). Default `false`.
- `opt.debug`, `opt.funLog`: `opt` that is not a plain object, or has an invalid value, is treated as not given; with `debug: true` a warning is written by `funLog` (default `console.warn`), without the given value.

The stream of `createParseStream`:

- `write(chunk, callback)` and `end(chunk, callback)`: `chunk` is a string or a `Uint8Array` (such as a `Buffer`) of UTF-8 bytes, which may be cut at any byte. Any other chunk emits `error`. The encoding argument of Node is accepted and not used. `end()`, `end(undefined)` and `end(null)` end without a chunk.
- `callback` is called once, after the call has returned, with `null`, or with the error when the input is invalid or was ignored because the stream has ended or was destroyed.
- After `destroy()` the input is ignored and only `close` is emitted.

## Breaking changes

### Later than 1.0.113

1. **A stream in the data that was already partly read is refused** by `stringifyByStream` and `createStringifyStream`, with `Readable Stream was partly read before it was serialized. The data already read have been lost`. What to do: pass streams that nobody has read from, or put the data already read and the rest into a new stream.
2. **`stringifyByStream` rejects with the reason itself when the top-level value fails**, the same as for a value inside the data: the error thrown by the `toJSON`, or `Unknown type "bigint". Please file an issue!` for a `BigInt`. The fixed message `invalid data: must be serializable to JSON` remains for a falsy reason. What to do: read the error itself, not its `cause`. `stringify` keeps the fixed message with the reason in `cause`.
3. **`createStringifyStream` fails when a top-level Promise gives `undefined`, a function or a Symbol**: `error` with `invalid data: must be serializable to JSON`, then `close`, and no `end`. What to do: handle `error`, or let the Promise give a value that has a JSON form.
4. **`stringifyByStream` awaits a Promise returned by the `toJSON` of a top-level function or `BigInt`**, the same as `createStringifyStream`. `stringify` does not await it, the same as `JSON.stringify`.
5. **A stream in the data that can not be read fails the output at once**, without waiting for the members before it. What to do: do not count on receiving the data of the members before it.
6. **When the output fails or is destroyed, the streams that promises in the data give later are destroyed too.** What to do: do not reuse them.
7. **`createParseStream` emits `error` for a chunk that is neither a string nor a `Uint8Array`**: `Invalid JSON (Unexpected chunk: must be a string or Uint8Array)`. What to do: convert the chunk before `write`, such as `JSON.stringify(value)` for an object or `new Uint8Array(buffer)` for an `ArrayBuffer`.
8. **A `filter` function of `createParseStream` that returns a Promise makes the stream emit `error`**: `invalid filter: a function must not return a Promise`. What to do: use a synchronous function; do asynchronous checks in the `data` handler.
9. **The stream of `createParseStream` emits nothing but `close` after `destroy()`**: the rest of the current chunk and later input are ignored. What to do: call `end()` instead when the remaining data are needed.

Also changed, no change needed: bytes given to `createParseStream` may be cut at any place, including a character cut into three or more chunks; a RegExp in `filter` with the `g` or `y` flag matches every key and keeps its `lastIndex`; `write` and `end` of `createParseStream` call their callback, and `end(undefined)` ends without a chunk; a native Promise of another realm in the data that rejects before its turn does not become an unhandled rejection.

### Later than 1.0.112

1. **`parse` and `parseByStream` reject input that is not a string.** Before: `undefined`, `null`, numbers, objects, Buffers and so on resolved `{}`. Now: they reject with `invalid str: must be a string`. An empty string still resolves `{}`. What to do: check the value before the call, or pass `str ?? ''` when a missing value should give `{}`.
2. **`stringify` rejects when the value can not be serialized** (circular reference, `BigInt`, a `toJSON` or getter that throws). Before: it resolved `''`. Now: it rejects with `invalid data: must be serializable to JSON`, the same outcome as `stringifyByStream`. What to do: replace the check for `''` by `catch`; `stringify(data).catch(() => '')` gives the old result.
3. **Error messages for invalid JSON no longer contain characters of the input.** Before: `parseByStream` and `createParseStream` gave messages such as `Invalid JSON (Unexpected "a" at position 1 in state STOP)`, with a position counted within one chunk. Now: `Invalid JSON (Unexpected character at position 1)`, where the position is the UTF-8 byte offset in the whole input. The fixed message of `parse` changed from `invalid v: must be a valid JSON text` to `invalid str: must be a valid JSON text`. What to do: do not read the input character from the message; use the position.
4. **`createParseStream` throws when `filter` is given but invalid.** Before: any other value, and also `[]` and `['']`, silently became `'$*'`. Now: `[]` selects the root value, `['']` selects the empty key, and the rest throws. What to do: leave `filter` out (or pass `undefined` or `null`) for `'$*'`.
5. **`createStringifyStream` accepts every input that `stringify` accepts** (`Date`, wrapper objects, class instances, tagged objects, primitives), and the message for the rest changed from `data is not object or array` to `invalid data: must be serializable to JSON`. What to do: if you relied on the throw to refuse primitives, check the type yourself.
6. **A failing stream of `createStringifyStream` ends.** Before: a failure emitted `error` (twice when it came from a stream in the data) and the output stayed open, or waited forever for a stream that had already ended, failed or been destroyed. Now: `error` once, then `close`; the unread streams in the data are destroyed. What to do: do not wait for `end` after `error`; do not reuse the streams of a failed output.
7. **A stream in the data that is already flowing is refused without being paused.** Before: it was paused and an `error` was emitted. Now: the output fails and the stream is left as it was. What to do: pass streams that nobody reads yet.
8. **`Object(1n)` fails like `1n`** in `stringifyByStream` and `createStringifyStream`, the same as `JSON.stringify`. Before: `{}`.

Also fixed, no change needed: keys give the same result as `JSON.parse` however they are written; a thenable whose `then` returns nothing is awaited; `toJSON` is read once, and is honored for `0n`; the time to serialize wide or deeply nested data is proportional to its size; `src/` imports only declared dependencies.

### Since 1.0.95

Changes since 1.0.95 (defect fixes; the behavior before was wrong or lossy, but code that relied on it may need a change):

1. **Invalid JSON is no longer swallowed.** `parse(str)` and `parseByStream(str)` now **reject** (with an `Error`) when `str` is a non-empty string that is not valid JSON, including truncated text (`'[1,2,'`), trailing commas (`'[1,]'`), missing values (`'{"a":}'`), numbers such as `'1.'`, several root values (`'1 2'`) and whitespace only. Before, `parse` resolved `{}` (indistinguishable from a valid `{}`) and `parseByStream` resolved `{}`, `undefined` or a partial value. An empty string still resolves `{}` (for non-string input see item 1 of [Later than 1.0.112](#later-than-10112)). To keep the old lenient behavior: `parse(str).catch(() => ({}))`.
2. **`createParseStream` reports truncated and invalid input.** The stream now emits `error` when the input ends before the JSON is complete (before: only `data` and `end`) and for trailing commas, missing values and invalid numbers. As with any `EventEmitter`, an `error` without a listener throws.
3. **`parseByStream` and `stringifyByStream` always return a Promise** (before, `parseByStream('null')`, `parseByStream('')` and `stringifyByStream` of a primitive returned a plain value). `parseByStream(' null ')` now resolves `null` (before: `undefined`).
4. **`parseByStream` of non-string input no longer coerces it to text** (`parseByStream(123)` gave `123`). It resolved `{}` up to 1.0.112 and rejects in later versions, the same as `parse`.
5. **`parseByStream` keeps characters above U+FFFF intact.** The input was cut into chunks in the middle of a surrogate pair, and the halves became U+FFFD (a string of 20000 emoji came back with 4 broken characters). `createParseStream` likewise no longer breaks a surrogate pair that is split between two string chunks written to it, and a Readable stream used as a value in `stringifyByStream`/`createStringifyStream` no longer breaks a multi-byte character that is split between two of its chunks.
6. **`stringifyByStream` and `createStringifyStream` output is now identical to `JSON.stringify`.** Before they could produce invalid JSON: a top-level string passed to `stringifyByStream` was not escaped (`'a"b'` gave `"a"b"`), a top-level `NaN` or `Infinity` was written as is, and an empty-string key was dropped by both functions (`{"":1}` gave `{1}`). Also: `toJSON(key)` now receives the key, `Number`/`String`/`Boolean` objects are unwrapped, `undefined`/function/Symbol members are skipped (arrays: `null`), a lone surrogate is escaped (it was emitted raw and turned into U+FFFD), and U+007F to U+009F, U+00AD, U+2028 and similar characters are no longer escaped as `\uXXXX` (still valid JSON, shorter, and equal to `JSON.stringify`).
7. **Minor:** `stringify(fn)` and `stringify(Symbol())` resolve `''` (before: `undefined`); `stringifyByStream` rejects instead of throwing synchronously when `toJSON` of the root value throws; `parse` and `stringify` now use `j2o` and `o2j` of [wsemi](https://github.com/yuda-lyu/wsemi), so the browser UMD bundle grows by about 49 KB and the web worker bundle by about 132 KB (they carry the diagnostic helpers of wsemi).

## Documentation
To view documentation or get support, visit [docs](https://yuda-lyu.github.io/w-json-stream/global.html).
