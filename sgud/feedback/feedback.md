# 回饋

任務結束時對自有套件、全域技能、全域設定之調整提案,一條一列(只增不改;處置結果另記一列並寫明承接哪一列).欄位: 日期、類別、對象、內容、依據.

| 日期 | 類別 | 對象 | 內容 | 依據 |
|---|---|---|---|---|
| 2026-12-06 | 自有套件 | wsemi(`j2o`、`o2j`) | 兩函數靜態匯入診斷模組鏈(`_diagIfAsked`→`getDiag`→`mask*`等),下游以rollup建UMD時即使從不開啟診斷,仍使打包增加約49KB(一般UMD,+58%)與約132KB(web worker UMD,+73%)。建議診斷鏈改為可被tree-shake(診斷出口以注入或動態匯入提供),或另提供不帶診斷之輕量版(僅回傳成敗與值)。 | 本套件`toolg/gDistRollup.mjs`同設定建至暫存夾: 修前85,169→修後134,879位元組(UMD)、180,126→312,754位元組(worker UMD);去掉j2o/o2j之變體80,964與168,982位元組(`sgud/rule/rulebook.md` R4) |
| 2026-12-06 | 全域設定 | 主控派工之A類(以wsemi函數取代自寫)判準 | A類替換之驗證項建議增列「打包體積增量」: 替換前後以同設定建置UMD與worker並比較。本次`parse`/`stringify`改用`j2o`/`o2j`於語意上等價,卻使web worker版增加73%,盤查時標為未量(U1),須於修正時才量得。 | `sgud/rule/rulebook.md` R4之實測 |
| 2026-12-06 | 全域設定 | 派工共通守則之外審「10 分鐘無輸出即終止」判準 | 對高推理檔位之Go方案審查者不易判定: 單一步驟之推理可長達13分鐘,期間工作階段資料庫無寫入、以遞補層派工又拿不到串流輸出,與停滯(服務無回應)難分。建議判準改以「工作階段最近一個步驟完成時間」或CPU/網路活性為依據,並於派工範本預設掛上`onStdout`或`--format json`事件落檔以便觀測。本輪審查者單步推理13分鐘後正常完成(共24.6分鐘、9條發現,其中1條為實證缺陷),若依10分鐘即終止將失去此外審。 | 本輪外審紀錄: 最後一步自18:02:57起至18:15:52完成(`opencode export`之訊息時間),完成前工作階段資料庫停止寫入10分鐘 |
| 2026-12-06 | 全域技能 | role-coder-for-validate(Step 2第8點) | 該點已載明Write/Edit會解碼`\uXXXX`;補充兩個實例: (1)原始碼註解內寫該序列亦會被解碼,解碼為U+2028時使`//`註解被截斷而成語法錯誤(`node --check`可立即發現);(2)並非所有碼點一致被解碼(實測U+007F左右之字元與孤立代理保持原樣,可見字元與U+2028被解碼),不能以「看起來沒被解碼」判斷安全,一律以`U+XXXX`或`\u{...}`書寫並回驗。 | 本輪`src/JsonStreamStringify.mjs`註解曾被截斷,修復紀錄見`sgud/exp/experience.md`第八節 |
| 2026-12-30 | 自有套件 | wsemi(`getOptReader`) | #5 `getOptReader`靜態匯入路徑檢查鏈(`_chkPathMsg`→`chkOrmStr`、`_winDevName`等),只讀一個布林選項之瀏覽器套件亦須帶入。建議路徑類檢查改為可被tree-shake,或另提供只含基本型別檢查之版本(與2026-12-06所列`j2o`、`o2j`之診斷鏈同一類問題)。 | 本套件以`toolg/gDistRollup.mjs`同設定建至暫存夾: 本輪前後UMD 142,880→160,965位元組、worker UMD 381,935→429,963位元組(含本套件自身增加之碼);sourcemap新增之wsemi模組為`setOwnKey`、`_safeText`、`chkOrmStr`、`_winDevName`,`getOptReader.mjs`原始碼77,413位元組(wsemi 1.9.130) |
| 2026-12-30 | 自有套件 | w-package-tools(`bNodePolyfill`) | #6 `runin:'browser'`且`bNodePolyfill:true`之產物,原始碼直接使用全域`process`時不會被補上,建置亦無警告,到瀏覽器執行該分支才得`process is not defined`;polyfill之stream亦無`destroy`。建議建置檢查對「開啟polyfill而仍引用未宣告之`process`、`global`、`Buffer`」印警告,並於JSDoc載明polyfill之stream為舊版介面。 | 本套件改前產物`into-stream.umd.js`於無頭瀏覽器呼叫`destroy()`即`ReferenceError: process is not defined`;`src/from2.mjs`改為明確`import process from 'process'`後正常(`sgud/rule/rulebook.md` R10) |
| 2026-12-30 | 處置 | 承接 #5、#6 | #5 已列入 wsemi 之改善項(先量各瀏覽器套件所占比例),#6 已列入 w-package-tools 之改善項。 | — |
| 2027-01-01 | 自有套件 | wsemi `pm2resolve` | #7 「標記原生Promise之拒絕而不等待」以`pm2resolve(() => v)()`達成,但得不到「是否為原生Promise」之結果;本套件尚有一處需要該結果(只登記原生Promise,不呼叫自訂thenable之`then`),故保留自寫之`onNativePromise`。建議wsemi於`ispm`之說明寫明它對自訂thenable之結果與是否呼叫`then`,或提供只認原生Promise之判定函數。 | `src/JsonStreamStringify.mjs`之`eachSource`;規則帳本R8規則5 |
| 2027-01-01 | 自有套件(處置) | wsemi `pm2resolve`、`ispm` | #8 承接 #7:主控採納說明之補充,列入 wsemi 下一輪;不另立判定函數(只有本套件一處需要). | 主控核對 |
