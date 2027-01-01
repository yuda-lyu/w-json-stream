# 狀態(現況)

本檔記錄當前已開發功能之最新狀態(規則帳本為藍圖,本檔為現況,兩者比對即知尚未做到者).只記現況,不寫過程(過程見`sgud/exp/experience.md`).

- 套件版本: 1.0.113;下列現況含晚於1.0.113之變更(見`README.md`〈Breaking changes〉之〈Later than 1.0.113〉)
- 正式相依: `jsonparse ^1.3.1`、`wsemi ^1.9.132`;`src`只匯入此二者,相對路徑與Node內建模組(R10)
- 全套測試: `npm test` 176案

## 功能現況

| 功能 | 狀態 | 規則帳本 | 測試檔 |
|---|---|---|---|
| `parse` | 完成: 非字串與無效JSON reject(訊息固定),空字串resolve`{}` | R3、R4、R9 | `parse.test.mjs`、`unit-parse-invalid.test.mjs`、`unit-parse-input.test.mjs` |
| `parseByStream` | 完成: 成敗同`parse`;單一根值,字元不損壞,各種寫法之鍵與JSON.parse相同;錯誤訊息只含整份輸入之位元組位置;含jsonparse無法精確處理之形式時改以JSON.parse解析(訊息同`parse`) | R1、R3、R6、R9 | `parseByStream.test.mjs`、`unit-parse-chunk-boundary.test.mjs`、`unit-parse-invalid.test.mjs`、`unit-parse-input.test.mjs` |
| `createParseStream(filter, opt)` | 完成: 截斷與無效輸入發一次error;位元組片段可於任意位元組切開,字串與位元組以外之片段發error;`filter`無效即拋,帶`g`、`y`之正則不漏,過濾函數回傳Promise者發error;`opt.withKey`送出`{ key, value }`含null(預設略過null);`write`、`end`支援回呼;銷毀後只發close;串流特性之寬鬆保留(多根值等) | R1、R3、R5、R9 | `createParseStream.test.mjs`、`unit-parse-chunk-boundary.test.mjs`、`unit-parse-invalid.test.mjs`、`unit-parse-input.test.mjs` |
| `stringify` | 完成: 與JSON.stringify相同,失敗reject(原因附於cause) | R2、R4 | `stringify.test.mjs`、`unit-stringify-parity.test.mjs`、`unit-stringify-input.test.mjs` |
| `stringifyByStream` | 完成: 輸出與JSON.stringify逐位相同,成敗同`stringify`,以原因本身reject;`toJSON`回傳之Promise一律等待;耗時與資料量成正比 | R2、R8 | `stringifyByStream.test.mjs`、`unit-stringify-parity.test.mjs`、`unit-stringify-input.test.mjs`、`unit-stringify-source.test.mjs` |
| `createStringifyStream` | 完成: 輸入範圍同`stringify`;失敗發一次error後close(根值於呼叫當下即知失敗者同步拋出);不可讀或已被讀走一部分之來源於登記時即失敗;來源串流三種結束皆釋放或移除監聽器;銷毀後靜默 | R2、R8 | `createStringifyStream.test.mjs`、`unit-stringify-parity.test.mjs`、`unit-stringify-input.test.mjs`、`unit-stringify-source.test.mjs` |
| web worker版(`stringify`、`parse`) | 完成: 成敗同主執行緒版 | R4 | 無自動化測試(以建置產物於無頭瀏覽器實測) |

## 已知缺口與待辦

- `JsonStreamStringify`直接使用`replacer`或循環改寫(`cycle`)時,空字串鍵傳給`replacer`之鍵名為`undefined`,`$ref`路徑少一層;本套件之公開函數不使用此二者。
- `createParseStream`之寬鬆(R3已知限制): 多根值串接(串流特性,保留)、`\u`後之冒號、前導零整數、孤立代理轉U+FFFD。
- 跨realm之包裝物件與toJSON不辨識,循環參照之錯誤訊息文字與JSON.stringify不同,`toJSON`回傳Promise時等待其結果: 不處理(已記於README與帳本R2)。
- 瀏覽器端無從得知來源串流是否已被讀走一部分: stream polyfill沒有對應之狀態(R8已知界限)。
- 打包體積: wsemi之診斷與選項檢查模組鏈佔UMD之大半(R4;建議見`sgud/feedback/feedback.md`)。

## 最近驗證

- 2027-01-01(dp2096,過濾函數回傳之Promise改以wsemi `pm2resolve`標記;行為不變): `npm test` 176 passing、0 failing;新舊對拍過濾函數1,000組、輸出端1,000組皆0處不同,未處理之拒絕0;改動行之機械變異3項全數轉紅;eslint無新增錯誤.
- 2026-12-31(js1982,外審發現之修正): `npm test` 176 passing、0 failing;eslint無新增錯誤(既有2個);readme-lint、private-guard、eol-check通過.
- 鑑別力: 新測試指向修前之`src`為16紅;17項修正逐項改回舊寫法皆有案轉紅;改動行之機械變異277項,補案後存活11項皆為等價.
- 新舊對拍13,831組0處不同(不含刻意改變之輸入);以建置產物於無頭瀏覽器實測主執行緒版與web worker版皆符合預期;UMD 160,965→164,827位元組.
