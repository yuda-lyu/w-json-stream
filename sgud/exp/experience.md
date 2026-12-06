# 累積經驗

本檔為執行工作時特有之累積經驗,留給後續之嘗試、執行與判斷,由agent自行編列、擴充與維護.過長時抽出舊者為`experience_<年月日>.md`,並於本檔註明何時抽出.

## 一、jsonparse(JSONStream之解析核心)之寬鬆與缺陷清單(2026-12-06實測,jsonparse 1.3.1)

jsonparse為位元組導向之容錯解析器,不是嚴格JSON驗證器;`createParseStream`直接暴露其行為。已實測之放行或損壞形式:
- 輸入結束時未閉合(`[1,2,`、`{"a":1`、未結束之字串)不報錯,只是不再發值(`end`照發)。
- 尾隨逗號`[1,]`、`{"a":1,}`與值缺漏`{"a":}`放行(VALUE狀態遇`}`、KEY狀態遇`}`皆`pop`)。
- 數字: `1.`、`-.5`、`1.e5`、`-01`放行(以`Number()`判斷);純數字且`Number(s).toString() !== s`者(前導零`007`、超出安全整數之`12345678901234567890`)送出**字串**而非數字。後者為刻意特性,前者為缺陷;兩者在token層無法區分(都是`STRING` token),故前導零只能在文字層偵測。
- `\u`後之十六進位判斷為`n < 0x40`,把`:;<=>?`當數字(`\u00:1`被當`\u0001`吃掉冒號)。
- 孤立代理: 字串內容經UTF-8位元組表示,孤立代理(原文或反斜線加u加d800之跳脫)一律變U+FFFD;且孤立之高代理跳脫會暫存到下一個反斜線u跳脫才寫出,使順序錯亂(輸入為跳脫之d800後接字元a再接跳脫之0041時,a會排在前面)。
- 物件以賦值建立,`__proto__`鍵改設原型(非自有屬性),值非物件時鍵直接遺失。
- 頂層數字須遇到非數字字元才結算,無結尾字元時不發值;`parseByStream`原做法靠包一層`}`才結算。
- 多個根值串接(`1 2`、`{"a":1}{"b":2}`)放行(JSONStream特性)。
- `null`值於JSONStream之`data != null`判斷被略過,故原`parseByStream`對null要特判,且` null `(前後有空白)得`undefined`。

處理手法: 無法於token層攔下者,在`parseByStream`以文字層regex偵測後退回`JSON.parse`(只多不漏,R6);`createParseStream`為串流,無整份文字可掃,只攔得到token層與結尾之問題(R3)。

## 二、parseByStream原包裝做法之陷阱

原做法把輸入包成`{"__system__":<輸入>}`再用`$*`取值: 輸入可帶逗號與`}`破壞包裝(`1,"x":2`得1、`{"a":1`被包裝之`}`補成完整而不報錯、`null,"a":null`通過);null被略過;陣列根值靠此才能走`$*`。改為以`JSONStream.parse`之`onRoot`回呼取整個根值並計數(須恰一個),不再包裝。教訓: 用「包一層」來取單一值時,要證明輸入無法逃出包裝(括號配對、逗號),否則無效輸入會靜默通過。

## 三、串流分塊與代理對

- `intoStream`以`Readable`之`size`(highWaterMark=16384)對字串`slice`,單位是UTF-16碼元,代理對跨邊界時半個代理對轉UTF-8成U+FFFD。包裝前綴之長度會改變邊界落點(原包裝前綴15碼元),所以對拍掃描要涵蓋邊界前後數十個位移,不能只掃新版之落點。
- 重現H3之測試資料: 偶數個補充平面字元剛好對齊偶數邊界而不會壞;`'a' + 補充平面字元 * N`之奇數前綴才每個邊界都切開(R1-6曾因此在修前版誤綠)。
- 修法選字串碼元運算而非先轉Buffer: 不依賴`TextEncoder`/`Buffer`差異,瀏覽器polyfill與Node一致;Buffer片段由jsonparse之`temp_buffs`處理跨片段多位元組字元。

## 四、through風格stream之事件與結尾檢查

- `through`之`end`函數於輸入結束時呼叫,在此補結尾檢查最自然(`parser.tState`、`parser.stack.length`、頂層數字以寫入空白結算)。補空白造成之字元錯誤要改報「提前結束」,否則訊息顯示一個使用者沒寫過的空白。
- 錯誤後jsonparse將`tState`設為`STOP`,後續位元組皆被忽略,所以一份輸入只會有一個error;`failed`旗標用來避免結尾檢查再發第二個。error之後仍照舊發`end`(既有行為,未改)。
- 未監聽`error`時`emit('error')`依EventEmitter慣例拋出: 截斷輸入從前靜默成功,現在會讓沒掛error處理器之使用端拋錯,屬預期之破壞性變更(README已列)。

## 五、對拍與鑑別力

- 隨機語料用固定種子之mulberry32,字元一律以數字碼點產生(不在原始碼寫跳脫序列)。參考序列化(`refSer`)加突變開關,驗證語料對六類差異皆有鑑別力;parse端以「前綴」與「單字元突變」對拍accept/reject與值,並自驗語料含截斷與尾隨逗號案。
- 修前版對語料之差異: stringify系3000例中約1700例不同(空字串鍵、toJSON鍵名、包裝物件、多跳脫字元等),修後0。
- 對拍時要先把已知之刻意差異排除(大整數字串、空字串輸入、多根值),否則真缺陷被已知差異淹沒。

## 六、體積量測

以`toolg/gDistRollup.mjs`同設定寫一支暫存建置腳本(改`fdSrc`/`fdTar`),分別建修前、修後與去掉j2o/o2j之變體至暫存夾(`rollupFiles`會清空`fdTar`,務必指向暫存夾)。結果見R4。j2o與o2j各自單獨使用即帶入同一條診斷模組鏈,所以做「只去掉一個」之變體看不出增量來源,要「兩個都去掉」才能歸因。

## 七、瀏覽器驗證

不要起安裝版Chrome/Edge。用別套件已安裝之`playwright-core`之`chromium.launch({ headless: true })`(不給channel,使用Playwright自帶之headless shell,版本須對應已快取之revision),以`page.route`供應一個假http起源之空頁(避免blob worker於about:blank之限制),再`addScriptTag({ path })`載入UMD,於頁內`window['w-json-stream']`呼叫。一次啟動、逐案開新context。

## 八、工具陷阱

- Write/Edit寫入內容中之`\uXXXX`(包含註解內)會被解碼成實際字元: 註解中寫`U+2028`使原始碼出現行分隔字元,`//`註解被截斷而`node --check`報語法錯誤。對策: 註解改寫為`U+2028`;正則用`\u{...}`加`u`旗標;寫完以`node --check`與Grep回驗。
- 本專案檔案為CRLF(工作樹),Edit工具保留CRLF,但自寫腳本以`\n`拼接會產生裸LF,改完以逐檔CRLF/LF行數檢查並補正。
- 在cmd下跑mocha寫`npx mocha ...`;不要用`node_modules/.bin/mocha`。
