# 狀態(現況)

本檔記錄當前已開發功能之最新狀態(規則帳本為藍圖,本檔為現況,兩者比對即知尚未做到者).只記現況,不寫過程(過程見`sgud/exp/experience.md`).

- 套件版本: 1.0.95(本輪未升版、未發布;下列「2026-12-06修正」皆為尚未發布之變更,待發布者另行處理)
- 相依: `jsonparse ^1.3.1`、`wsemi ^1.9.104`(已為最新)
- 全套測試: `npm test` 通過104案(舊6檔66案 + 新3檔38案);另對修前原始碼之鏡像根,新3檔38案中31案紅(其餘7案為3個對拍自驗案與4個行為保持之釘住案)

## 功能現況

| 功能 | 狀態 | 規則帳本 | 測試檔 |
|---|---|---|---|
| `parse`(Promise化JSON.parse,以j2o) | 完成: 無效JSON reject,空字串/非字串resolve`{}` | R3、R4 | `parse.test.mjs`、`unit-parse-invalid.test.mjs` |
| `parseByStream` | 完成: 單一根值、截斷/無效reject、` null `得null、字元不損壞;含jsonparse無法精確處理之形式時退回JSON.parse | R1、R3、R6 | `parseByStream.test.mjs`、`unit-parse-chunk-boundary.test.mjs`、`unit-parse-invalid.test.mjs` |
| `createParseStream` | 完成: 截斷與無效輸入發error;字串片段不切開代理對;串流特性之寬鬆保留(多根值等) | R1、R3、R5 | `createParseStream.test.mjs`、`unit-parse-chunk-boundary.test.mjs`、`unit-parse-invalid.test.mjs` |
| `stringify`(以o2j) | 完成: 與JSON.stringify相同,失敗與無法序列化回`''` | R2、R4 | `stringify.test.mjs`、`unit-stringify-parity.test.mjs` |
| `stringifyByStream` | 完成: 輸出與JSON.stringify逐位相同,一律回傳Promise,失敗reject | R2 | `stringifyByStream.test.mjs`、`unit-stringify-parity.test.mjs` |
| `createStringifyStream` | 完成: 輸出與JSON.stringify逐位相同 | R2 | `createStringifyStream.test.mjs`、`unit-stringify-parity.test.mjs` |
| web worker版(`stringify`、`parse`) | 沿用: 於Chromium實測可用,`parse`對無效輸入reject | R4 | 無自動化測試(建置產物以Playwright headless shell一次性實測) |

## 已知缺口與待辦

- 打包體積: 使用j2o/o2j使UMD +49.7KB(+58%)、worker +132.6KB(+74%)(R4);是否接受待主控裁示,若不接受可改回自寫try/catch(兩處)。
- 向wsemi建議: j2o/o2j之診斷模組鏈改為可摒除(`sgud/feedback/feedback.md`)。
- `createParseStream`之D類寬鬆(R3已知限制)未處理: 多根值串接(屬串流特性,保留)、`\u`後之冒號、前導零整數、孤立代理轉U+FFFD、`__proto__`鍵。
- `Object(1n)`輸出`{}`(JSON.stringify拋錯)、跨realm之包裝物件與toJSON、循環參照之錯誤訊息文字不同、`toJSON`回傳Promise時等待其結果: 不處理(已記於README與帳本R2)。
- `stringify`不reject而`stringifyByStream`reject: 兩者失敗通道不對稱,維持既有(是否統一待裁示)。
- 未升版、未發布、`dist/`與`docs/`為舊建置(發布流程自動重產)。

## 最近驗證

- 2026-12-06: `npm test` 104案全綠(連跑4次);新測試之隨機對拍: stringify系10000例(`stringifyByStream`、`stringify`、`createStringifyStream`)差異0,parse系(前綴3456例、單字元突變1841例、長字串300例等)差異0;機械變異檢查(改動行200項)全殺;建置出之UMD於Chromium 159(headless shell)實測: 修前H3/H4/無效輸入缺陷重現,修後全部正確。
