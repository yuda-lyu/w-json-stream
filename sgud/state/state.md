# 狀態(現況)

本檔記錄當前已開發功能之最新狀態(規則帳本為藍圖,本檔為現況,兩者比對即知尚未做到者).只記現況,不寫過程(過程見`sgud/exp/experience.md`).

- 套件版本: 1.0.112;下列現況含晚於1.0.112之變更(見`README.md`〈Breaking changes〉之〈Later than 1.0.112〉)
- 正式相依: `jsonparse ^1.3.1`、`wsemi ^1.9.130`;`src`只匯入此二者,相對路徑與Node內建模組(R10)
- 全套測試: `npm test` 160案

## 功能現況

| 功能 | 狀態 | 規則帳本 | 測試檔 |
|---|---|---|---|
| `parse` | 完成: 非字串與無效JSON reject(訊息固定),空字串resolve`{}` | R3、R4、R9 | `parse.test.mjs`、`unit-parse-invalid.test.mjs`、`unit-parse-input.test.mjs` |
| `parseByStream` | 完成: 成敗同`parse`;單一根值,字元不損壞,各種寫法之鍵與JSON.parse相同;錯誤訊息只含整份輸入之位元組位置;含jsonparse無法精確處理之形式時改以JSON.parse解析 | R1、R3、R6、R9 | `parseByStream.test.mjs`、`unit-parse-chunk-boundary.test.mjs`、`unit-parse-invalid.test.mjs`、`unit-parse-input.test.mjs` |
| `createParseStream(filter, opt)` | 完成: 截斷與無效輸入發一次error;`filter`無效即拋;`opt.withKey`送出`{ key, value }`含null(預設略過null);串流特性之寬鬆保留(多根值等) | R1、R3、R5、R9 | `createParseStream.test.mjs`、`unit-parse-chunk-boundary.test.mjs`、`unit-parse-invalid.test.mjs`、`unit-parse-input.test.mjs` |
| `stringify` | 完成: 與JSON.stringify相同,失敗reject(原因附於cause) | R2、R4 | `stringify.test.mjs`、`unit-stringify-parity.test.mjs`、`unit-stringify-input.test.mjs` |
| `stringifyByStream` | 完成: 輸出與JSON.stringify逐位相同,成敗同`stringify`;耗時與資料量成正比 | R2、R8 | `stringifyByStream.test.mjs`、`unit-stringify-parity.test.mjs`、`unit-stringify-input.test.mjs`、`unit-stringify-source.test.mjs` |
| `createStringifyStream` | 完成: 輸入範圍同`stringify`;失敗發一次error後close;來源串流三種結束皆釋放或移除監聽器;銷毀後靜默 | R2、R8 | `createStringifyStream.test.mjs`、`unit-stringify-parity.test.mjs`、`unit-stringify-input.test.mjs`、`unit-stringify-source.test.mjs` |
| web worker版(`stringify`、`parse`) | 完成: 成敗同主執行緒版 | R4 | 無自動化測試(以建置產物於無頭瀏覽器實測) |

## 已知缺口與待辦

- 一個多位元組字元被切成三段以上之Buffer片段寫入`createParseStream`時,有效輸入會報錯(jsonparse 1.3.1之片段接合只處理兩段;字串片段不受影響)。
- `JsonStreamStringify`直接使用`replacer`或循環改寫(`cycle`)時,空字串鍵傳給`replacer`之鍵名為`undefined`,`$ref`路徑少一層;本套件之公開函數不使用此二者。
- `createParseStream`之寬鬆(R3已知限制): 多根值串接(串流特性,保留)、`\u`後之冒號、前導零整數、孤立代理轉U+FFFD。
- 跨realm之包裝物件與toJSON不辨識,循環參照之錯誤訊息文字與JSON.stringify不同,`toJSON`回傳Promise時等待其結果: 不處理(已記於README與帳本R2)。
- 打包體積: wsemi之診斷與選項檢查模組鏈佔UMD之大半(R4;建議見`sgud/feedback/feedback.md`)。

## 最近驗證

- 2026-12-30(js1808): 全套160案全綠;新舊對拍有效輸入(解析,串流事件,序列化,`JsonStreamStringify`之replacer,縮排與循環改寫)差異0;寬物件20萬鍵由逾50秒降為1秒內,輸出不變;只裝正式相依之乾淨夾可匯入`src/WJsonStream.mjs`;建置產物於無頭瀏覽器實測(含web worker版)通過。
