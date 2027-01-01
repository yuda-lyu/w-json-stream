# 規則帳本

本檔為套件設計與開發階段之規則帳本(藍圖),為要求程式碼須長成什麼樣,或由規格產出之測試(項目/說明/流程)有哪些,包含軸、單一擁有者、已知限制、破壞性變更紀錄,以及對應是哪些測試檔案或指令等,由agent自行編列、擴充與維護.當前已做到哪些記於`sgud/state/state.md`.過長時依類型拆為`rulebook_<類型>.md`,本檔只留索引.

本套件定位: 以串流解析與產生JSON之工具(`parse`/`stringify`、`parseByStream`/`stringifyByStream`、`createParseStream`/`createStringifyStream`),並可於web worker內執行`parse`/`stringify`.原始碼為五個移植檔(into-stream、from2、JSONStream、through、json-stream-stringify)加上`WJsonStream.mjs`之包裝.

## 索引

| 規則 | 內容 | 測試檔 |
|---|---|---|
| R1 | 分塊與字元邊界(不切開UTF-16代理對) | `test/unit-parse-chunk-boundary.test.mjs` |
| R2 | stringify、stringifyByStream與createStringifyStream之輸出須與JSON.stringify逐位相同,失敗方式一致 | `test/unit-stringify-parity.test.mjs`、`test/unit-stringify-input.test.mjs` |
| R3 | 截斷與無效輸入之失敗通道(parse、parseByStream、createParseStream) | `test/unit-parse-invalid.test.mjs` |
| R4 | parse/stringify使用wsemi之j2o/o2j(含打包體積) | `test/unit-parse-invalid.test.mjs`、`test/unit-stringify-parity.test.mjs` |
| R5 | 移植碼之範圍、已做之修補點、不改之站點與理由 | (R1至R3之測試) |
| R6 | parseByStream退回JSON.parse之條件(jsonparse無法精確處理之文字形式) | `test/unit-parse-invalid.test.mjs`(R3-12)、`test/unit-parse-chunk-boundary.test.mjs`(R1-4) |
| R7 | 測試之配置與對拍規則 | 全部 |
| R8 | 序列化之失敗出口,來源串流之收尾,輸出銷毀後之靜默 | `test/unit-stringify-source.test.mjs` |
| R9 | 解析端之鍵,過濾設定,選項,輸入檢查與錯誤訊息 | `test/unit-parse-input.test.mjs` |
| R10 | `src`之匯入範圍(只裝正式相依,瀏覽器皆可用)與移植串流之陣列來源 | `test/unit-src-imports.test.mjs` |

破壞性變更紀錄: 見`README.md`之〈Breaking changes〉(晚於1.0.113者9項,晚於1.0.112者8項,1.0.95起者7項)與〈Differences from JSON.parse and JSON.stringify〉(刻意保留之差異).

## R1 分塊與字元邊界

**規則**: 任何把字串切塊再轉為UTF-8位元組之處,塊邊界不得落在UTF-16代理對中間(切開之半個代理對於`Buffer.from`時成為U+FFFD,字元損壞而仍成功回傳).僅以UTF-16碼元運算判定(高代理`0xD800-0xDBFF`後接低代理`0xDC00-0xDFFF`),不依賴`TextEncoder`/`TextDecoder`,故Node與瀏覽器(含web worker)行為相同.位元組片段可於任意位元組切開: jsonparse之`temp_buffs`只接合兩段(首段由其自存,其後之片段須一次給足該字元所餘之位元組),故不足`parser.bytes_remaining`者於`JSONStream.mjs`之`feed`複製於`held`,併入下一片段再交出.首段不自行留置,無效位元組與字串外之錯誤因而維持原時點與原位置.

**盤點指令**:
- `git grep -n "\.slice(" -- src/intoStream.mjs`
- `git grep -n "Buffer.from(" -- src/JSONStream.mjs src/intoStream.mjs`

**站點全集與判準**:

| 站點 | 判準 |
|---|---|
| `intoStream.mjs`字串分支之`input.slice(0, n)` | 已套: 塊尾為高代理且下一碼為低代理則少取一碼(`size`為1時多取一碼) |
| `intoStream.mjs`同分支遇Buffer輸入之位元組切分 | 刻意不套: 由寫入端`feed`接合(R1-9、R1-11) |
| `JSONStream.mjs`之`feed`收到不足以補完字元之位元組片段 | 已套: 複製於`held`(使用端可於`write`後重用其緩衝區,R1-12),併入下一片段;輸入於字元中間結束者為提前結束 |
| `intoStream.object`、迭代器/非同步迭代器/Promise分支 | 刻意不套: 片段由呼叫端提供,物件模式不分塊 |
| `JSONStream.mjs`之`parse`寫入端收到字串片段(`stream.write(string)`) | 已套: 結尾高代理暫存於`carry`併入下一片段;下一片段為Buffer時單獨寫出(轉U+FFFD);結束時仍暫存者單獨寫出 |
| `WJsonStream.mjs`之`parseByStream` | 經`intoStream`已套;含孤立代理者改走JSON.parse(R6) |
| `JsonStreamStringify.mjs`之`processReadableString`(stringify之Readable字串模式值,每塊為Buffer) | 已套: 以`StringDecoder`解碼(多位元組字元被切在兩塊之間時暫存前半,結尾殘留不完整位元組轉U+FFFD);原版各塊獨立`toString()`(外審發現,測試R2-13) |

**測試對應**: `unit-parse-chunk-boundary.test.mjs` R1-1(20000個補充平面字元等9種長度)、R1-2(跨第1個分塊邊界之61個位移)、R1-3(跨多個分塊之密集字元)、R1-4(隨機長字串含孤立代理,與JSON.parse對拍)、R1-5(對拍自驗: 重現舊缺陷之突變須被語料抓到)、R1-6與R1-7(`intoStream`每塊為合法UTF-8與小size案)、R1-8(createParseStream字串片段任意切點)、R1-9(Buffer片段任意位元組切點;完整JSON後多一個孤立高代理須報錯)、R1-10(代理對之碼元邊界: D800/DC00、DBFF/DFFF、D7FF、E000,逐碼元片段)、R1-11(2、3、4位元組字元之全部切法窮舉,含有效、無效與提前結束者,事件與錯誤位置同整段寫入)、R1-12(使用端於`write`後改寫其緩衝區)、R2-13(stringify之Readable值)。`intoStream`與`JSONStream`以位元遮罩`(c & 0xFC00) === 0xD800`(高代理)與`=== 0xDC00`(低代理)判斷,邊界由R1-7之表與R1-10逐碼元驗證。

**已知限制**: 孤立代理無法以UTF-8表示,串流路徑(`createParseStream`)會轉為U+FFFD;`parseByStream`以R6退回JSON.parse而保留。

## R2 stringify與JSON.stringify之一致性

**規則**: 在`JSON.stringify`有定義之輸入上,`stringifyByStream`(含`stringify`)與`createStringifyStream`之輸出須與`JSON.stringify`逐位相同: 頂層原始值經`o2j`(不手拼字串)、字串跳脫取`JSON.stringify`之結果(含孤立代理跳脫為小寫十六進位、不多跳脫U+007F至U+009F與U+2028等)、`NaN`與`±Infinity`為`null`、物件成員之`undefined`/函數/Symbol略過、陣列內為`null`、空字串鍵須輸出、`toJSON(key)`接收鍵名(成員為鍵、陣列元素為索引字串、根為空字串)、`Number`/`String`/`Boolean`包裝物件取原始值。

**刻意與JSON.stringify不同(逐條)**:
1. `JSON.stringify`得`undefined`之頂層值(`undefined`、Symbol、沒有`toJSON`之函數),`stringify`與`stringifyByStream`回傳`''`(既有約定,既有測試釘住);`stringifyByStream`之根值為Promise而得此等值者亦同;帶`toJSON`之頂層函數同`JSON.stringify`,序列化其結果。
2. 值為Promise/thenable(含`toJSON`回傳者,根值為函數或BigInt而其`toJSON`回傳者亦同,R2-25;`stringify`為同步而不等待)時等待其結果,值為Readable stream時讀取其內容(串流特性,測試R2-10、R2-14;`JSON.stringify`對Promise輸出`{}`)。
3. 無遞迴深度限制(以堆疊迭代)。
4. 序列化失敗(循環參照、BigInt、`toJSON`或存取器拋錯)時`stringify`與`stringifyByStream`皆reject(不同步拋),對同一輸入同為成功或同為失敗(R2-17);`stringify`之訊息固定而原因附於`cause`,`stringifyByStream`不論根值或內層皆以原因本身reject,以假值(`undefined`、`null`、`0`、`''`等)拋錯或拒絕者為固定訊息(R2-26)。
5. 跨realm(如iframe)之包裝物件與`toJSON`函數因`instanceof`不成立而不辨識。
6. `createStringifyStream`之輸入範圍同`stringify`;`JSON.stringify`得`undefined`者無JSON可送出,以`invalid data: must be serializable to JSON`失敗: 呼叫當下即知者同步拋出(R2-15、R2-16),根值為Promise而得此等值者發`error`再`close`而無`end`(R2-24)。

**盤點指令**:
- `git grep -n "key !== undefined\|toJSON\|instanceof Number\|JSON.stringify" -- src/JsonStreamStringify.mjs`
- `git grep -n "o2j\|JsonStreamStringify" -- src/WJsonStream.mjs`

**站點全集與判準**(`JsonStreamStringify.mjs`):

| 站點 | 判準 |
|---|---|
| `escapeString`、`quoteString` | 已改: 取`JSON.stringify(string)`(去頭尾引號);原版為json2之跳脫表 |
| `addToStack`之`toJSON`呼叫 | 已改: 傳鍵名;只有物件、函數與BigInt(含`0n`)取`toJSON`,與語言規格同,每個值只讀一次(R2-18、R2-19) |
| `addToStack`之包裝物件展開 | 已加: Number/String/Boolean/BigInt(`instanceof`,同一realm) |
| `processPromise` | 已改: 以`Promise.resolve(x).then(…)`等待,thenable之`then`不須回傳Promise(R2-20) |
| 堆疊與物件鍵之走訪 | 已改: 堆疊頂端在陣列尾端(`push`/`pop`),鍵以索引取出;不得用`shift`、`unshift`、`splice`走訪(耗時隨資料量平方成長,R2-22) |
| `addToStack`之`typeof ... === 'symbol'` | 已改: 檢查`realValue`(toJSON/replacer之結果),原版檢查原值 |
| `addToStack`之鍵名輸出條件 | 已改: `key !== undefined`(原版`&& key`漏空字串鍵) |
| `cycler`、`path`、`replacerFunction`之`key \|\| index` | 刻意不改: 本套件建構時`cycle=false`、不傳replacer,不執行 |
| `processPrimitive`之非有限數與BigInt | 不改: 原已正確(`null`/拋錯) |
| `processReadableString`之`escapeString` | 隨`escapeString`改,串流特性保留(R2-10) |

`WJsonStream.mjs`: `stringifyByStream`之函數與BigInt先取其`toJSON`(只讀一次),有則以只含該`toJSON`之物件走串流;BigInt一律走串流(失敗訊息同內層);其餘原始值與沒有`toJSON`之函數走`o2j`;物件以`new JsonStreamStringify`;建構同步拋錯轉reject;一律回傳Promise。`createStringifyStream`以建構函數之第5參數(`needRoot`)使沒有JSON可送出之根值失敗。

**測試對應**: `unit-stringify-parity.test.mjs` R2-1(頂層原始值表)、R2-2(空字串鍵)、R2-3(toJSON鍵名)、R2-4(包裝物件與略過規則)、R2-5(跳脫)、R2-6(刻意差異與reject)、R2-7(stringify)、R2-8(隨機10000例,三個函數對拍)、R2-9(語料鑑別力: 六種植入差異皆被抓到)、R2-10(串流特性保留)、R2-11(原始值不起串流,於同一微任務序內完成)、R2-12(共享參照與真循環)、R2-13(Readable各塊切開多位元組字元)、R2-14(`toJSON`回傳Promise);`unit-stringify-input.test.mjs` R2-15(輸入範圍)、R2-16(無JSON可送出者)、R2-17(兩函數同成敗)、R2-18(`toJSON`只讀一次)、R2-19(原始值原型之`toJSON`,有無定義各以子行程跑)、R2-20(thenable)、R2-21(尚未輪到即已拒絕之Promise)、R2-22(走訪次數)、R2-23(直接使用`JsonStreamStringify`時`$ref`與`path`之次序)、R2-24(根值為Promise而沒有JSON可送出)、R2-25(根值為函數或BigInt而`toJSON`回傳Promise)、R2-26(根值失敗之原因)。隨機語料含共享參照(同一物件出現多處,非循環)與`toJSON`回傳Symbol/undefined。

## R3 截斷與無效輸入之失敗通道

**規則**: `parse`與`parseByStream`對「非空字串但不是合法JSON」(含截斷、尾隨逗號、值缺漏、不合文法之數字、多個根值、僅空白)一律reject(Error),不得回`{}`、`undefined`或部分值;空字串視為無內容,resolve`{}`;非字串(含未給)以固定訊息reject(R9)。`createParseStream`於輸入結束時JSON尚未完整、或遇尾隨逗號/值缺漏/不合文法之數字時發`error`事件(只發一次)。

**失敗通道表**:

| 輸入 | parse | parseByStream | createParseStream |
|---|---|---|---|
| 空字串 | resolve `{}` | resolve `{}` | 不適用(收片段) |
| 非字串(含未給) | reject | reject | 不適用(收片段) |
| 合法JSON(含` null `、假值根值) | resolve值 | resolve值 | 依filter送data |
| 截斷、尾隨逗號、值缺漏、不合文法之數字 | reject | reject | `error`(一次)後仍發`end` |
| 僅空白 | reject | reject | 無data、無error(0個根值) |
| 多個根值(`1 2`) | reject | reject | 放行(串流特性) |

**盤點指令**:
- `git grep -n "failed\|flushing\|onRoot\|C\.RIGHT_BRACE\|C\.RIGHT_BRACKET\|C\.NUMBER" -- src/JSONStream.mjs`
- `git grep -n "j2o\|nRoot" -- src/WJsonStream.mjs`

**站點全集與判準**(`JSONStream.mjs`之`parse`):

| 站點 | 判準 |
|---|---|
| 結尾檢查(through之end函數) | 已加: 頂層數字以空白結算;`tState !== START`或`stack.length > 0`即發`Invalid JSON (Unexpected end of JSON input)` |
| `parser.onToken`之`}`檢查 | 已加: `{"a":}`(VALUE+OBJECT)與`{"a":1,}`(KEY且key已有值) |
| `parser.onToken`之`]`檢查 | 已加: `[1,]`(VALUE+ARRAY且索引不為0) |
| `parser.onToken`之NUMBER檢查 | 已加: `rxJsonNumber`(擋`1.`、`-.5`、`1.e5`、`-01`) |
| `fail`(由`parser.charError`、`parser.parseError`、`parser.onError`與`onToken`共用) | 唯一之`error`出口: 只發一次並停止處理其後之輸入;補空白結算時之字元錯誤改報提前結束;訊息見R9 |
| 第3參數`onRoot` | 已加: 每完成一個根值(含假值與null)回呼,供`parseByStream`取整個根值 |
| jsonparse放行而本套件未攔下者 | 刻意不改(D類,見下) |

`WJsonStream.mjs`: `parse`以`j2o`(`returnWithStateAndMsg`)判成敗;`parseByStream`不再以`{"__system__":...}`包裝(輸入之逗號與括號可破壞包裝而使無效輸入通過、null不被送出),改以`onRoot`計根值,須恰一個,0個或多個皆reject。

**已知限制(D類,串流路徑放行,`parse`與`parseByStream`拒絕)**: 多個根值串接;`\u`後含冒號等0x3A至0x3F字元(jsonparse之十六進位判斷`n < 0x40`);前導零整數(`007`,jsonparse視為字串);孤立代理轉U+FFFD。`parseByStream`以R6退回JSON.parse而拒絕/保留。純數字且無法精確表示之整數字面值(`12345678901234567890`)於`parseByStream`與`createParseStream`為字串(jsonparse特性,保留大整數ID精度;`parse`為數字),測試R3-10釘住。

**測試對應**: `unit-parse-invalid.test.mjs` R3-1(71個無效/截斷輸入,parse與parseByStream)、R3-2(createParseStream單一error)、R3-3(錯誤訊息為提前結束)、R3-4(合法輸入含` null `)、R3-5(空字串)、R3-6(分段寫入)、R3-7(前綴對拍)、R3-8(單字元突變對拍)、R3-9(語料鑑別力: 植入「自動補齊未閉合結構並容忍尾隨逗號」之寬鬆實作,同一組前綴與突變語料須有大量案例觀察到差異)、R3-10與R3-11(已知差異釘住)、R3-12(退回JSON.parse之條件)、R3-13(各失敗路徑之錯誤訊息互不相同)、R3-14(BOM開頭須reject)。

## R4 使用wsemi之j2o與o2j

**規則**: `parse`以`j2o(str, { returnWithStateAndMsg: true })`取得成敗(不以預設模式之回傳值判斷,因失敗之`{}`與合法`{}`無從分辨);`stringify`以`o2j(data, false, { returnWithStateAndMsg: true, funLog })`(失敗以固定訊息reject,`funLog`所得之原因附於`cause`),`stringifyByStream`之原始值路徑(BigInt除外)直接用`stringify`。不自寫等價之try/catch。

**打包體積(2026-12-06實測,以`toolg/gDistRollup.mjs`同設定建至暫存夾)**: UMD `w-json-stream.umd.js` 85,169→134,879位元組(+49,710,+58.4%);worker `w-json-stream.wk.umd.js` 180,126→312,754位元組(+132,628,+73.6%)。兩函數各自單獨使用即帶入同一條wsemi診斷模組鏈(`_diagIfAsked`→`getDiag`等),增量不可加;兩者皆不用且保留其餘修正時為80,964與168,982位元組。此為使用j2o/o2j之代價,已回報主控;若改回自寫try/catch只需換`parse`與`stringify`兩處。

**盤點指令**: `git grep -n "j2o\|o2j" -- src`

## R5 移植碼之範圍

**規則**: `src/`內五個移植檔(原專案: into-stream、from2、JSONStream、through、json-stream-stringify)只做下列已記錄之修補,其餘維持原作者寫法(含已知之style與限制),不為「像wsemi」而重寫。自寫之`WJsonStream.mjs`才套用wsemi之函數。

| 檔 | 先前之改寫(依檔頭註解) | 本輪之修補點 |
|---|---|---|
| `intoStream.mjs` | 改為ES module;`from2`改本地檔 | 字串分塊不切開代理對(R1) |
| `from2.mjs` | `readable-stream`改`stream` | `inherits`改取自`util`,`process`改為匯入,陣列來源以索引取出(R10) |
| `JSONStream.mjs` | 只保留`parse`,依賴本地`through` | 結尾檢查、嚴格化三處、`onRoot`、字串片段`carry`(R1、R3);自有屬性寫入、`withKey`、空字串鍵、錯誤訊息、片段型別、正則與過濾函數、銷毀後停止(R9);位元組片段`held`(R1) |
| `through.mjs` | 改寫為ES6 | 暫停期間之緩衝以索引取出(R9-11);`write`、`end`之回呼,`end(undefined)`,`destroyed`屬性與銷毀後停止(R9) |
| `JsonStreamStringify.mjs` | 改為本地`stream`/`timers`匯入 | 跳脫、`toJSON`鍵名、包裝物件、鍵名條件(R2);Readable字串模式以`StringDecoder`解碼(R1);走訪方式、`toJSON`只讀一次、thenable(R2);失敗出口與來源收尾(R8) |

**不改之站點與理由(2026-12-05盤查之D類,記為JS4至JS7)**:

| 站點 | 理由 |
|---|---|
| `intoStream.mjs`之`instanceof ArrayBuffer`/`isView` | 套件內只餵字串;換成wsemi之`isab`會改變移植碼 |
| `JsonStreamStringify.mjs`之thenable/串流型別偵測 | wsemi之`ispm`不收純thenable,改用會改變序列化結果 |
| `JsonStreamStringify.mjs`之`escapeString`(原跳脫表) | 無等價之wsemi函數;本輪因R2改取`JSON.stringify`(非為wsemi化) |
| `from2.mjs`、`JSONStream.mjs`之`typeof`分派 | 移植碼內部,無需替換 |

**升級移植碼時**: 對照原專案之變更,保留上表之修補點與各檔檔頭之改寫說明,並重跑R1至R3之全部測試。

## R6 parseByStream退回JSON.parse之條件

**規則**: `parseByStream`於下列文字形式改以`parse`(JSON.parse)解析,使結果與`parse`相同(只多不漏: 誤中者僅失去串流,結果仍正確;修改條件時不得出現漏判)。站點為`WJsonStream.mjs`之`rxLoneSurrogate`與`rxRiskyText`:

| 條件 | 理由 |
|---|---|
| 孤立代理(`rxLoneSurrogate`,`u`旗標以碼點比對) | UTF-8位元組無法表示,串流路徑轉U+FFFD |
| `\u`後不足4位十六進位 | jsonparse把0x3A至0x3F字元當十六進位數字而放行無效跳脫 |
| `\u`加代理碼元(U+D800至U+DFFF)之跳脫 | 孤立者轉U+FFFD且與後續字元順序錯亂 |
| 前導零整數(開頭或空白/逗號/冒號/左中括號後接`0`再接數字) | jsonparse視為字串而不報錯 |

**不使用**: lookbehind(舊版Safari不支援語法而整包失效)。

**盤點指令**: `git grep -n "rxLoneSurrogate\|rxRiskyText" -- src`

**測試對應**: R3-12(每一條件各有斷言)、R1-4(隨機含孤立代理)、R3-1(無效輸入)。

## R7 測試之配置與對拍

- 測試檔前綴`unit-`(皆為純函式與stream,不起server);既有`parse.test.mjs`等六檔為舊命名,保留不改名。測試輔助放`test/tools/`(`fuzzJson.mjs`: 固定種子之隨機字串/值/JSON文字產生器,字元一律以數字碼點產生;`parity.mjs`: 與JSON.parse、JSON.stringify之對拍比對函數)。
- 對拍之種子固定(R2-8、R2-9用20261206,R1-4用7,R3-7用31,R3-8用32),語料須自證鑑別力: R1-5、R2-9、R3-9各以植入之差異驗證同一語料抓得到。
- 修前紅: 以只複製檔案之鏡像根(修前`src/`加新測試),`npx mocha --no-parallel`逐檔跑;載入失敗與斷言失敗分列。
- 全套指令: `npm test`(`mocha --parallel "test/*.test.mjs" --timeout 180000`);無e2e、無外部連線;瀏覽器端以建置出之UMD於Playwright自帶之headless shell實測(一次性,未入測試)。
- 改動範圍 → 測試檔: `intoStream.mjs`→R1;`from2.mjs`→R1、R10;`JsonStreamStringify.mjs`/`destroyStream.mjs`→R2、R8;`onNativePromise.mjs`→R8;`JSONStream.mjs`/`through.mjs`→R1、R3、R9;`WJsonStream.mjs`→全部。皆為非瀏覽器測試,一律全跑。

## R8 序列化之失敗出口與來源串流之收尾

**規則**(`JsonStreamStringify.mjs`,`stringifyByStream`與`createStringifyStream`共用):
1. 任何失敗一律經`fail`: `error`恰發一次,其後不送資料,不發`end`而發`close`;以假值拋錯或拒絕者改以固定訊息之Error回報.根值於呼叫當下即知失敗者(含根值即為不可讀之來源)於建構時同步拋出(`stringifyByStream`轉為reject),內層者一律發事件.
2. 來源串流於加入時與每次等待前以`getSourceError`判斷: 已出錯者以其原因失敗;已結束,已銷毀(或已關閉)而未結束者以固定訊息失敗;流動中(他人正在讀)者失敗而不改變其狀態.尚未由本輸出讀取者另以`getUnreadError`判斷: 已有資料被他人讀走者(Node之`readableDidRead`,取自`_readableState.dataEmitted`)以固定訊息失敗(R8-21).不得在不會再有事件之來源上等待.
3. 資料內之來源於走到其所在物件時即登記`error`監聽並檢查(不待輪到),登記時已不可讀,已被讀走一部分或其後出錯者即整體失敗,不等前面之成員完成(R8-22);多個者以資料中之最前者為原因;由存取器,`toJSON`或`replacer`取得者亦同(R8-14,R8-19).流動中而尚未送出資料者於輪到時判斷.登記之走訪不觸發存取器,不進入包裝物件與有`toJSON`或`then`之物件(其內之串流不會被序列化),亦不逐一走訪型別陣列之元素(R8-26).
4. 成功,失敗,銷毀三種結束皆經`release`: 移除本套件所加之全部監聽器;未讀完而結束者銷毀來源(流動中者除外),來源自己之`destroy`拋錯不影響原因與其他來源.資料內尚未取用之原生Promise與等待中之Promise,其後才解析出之來源一併銷毀(`releasePromise`,R8-25);尚未輪到之自訂thenable不呼叫其`then`.
5. 輸出銷毀後不再取用資料(`toJSON`,存取器不再被呼叫),不再發`data`,`end`,`readable`,`error`;於任一`data`處理函數內銷毀者,`addToStack`於送出後重查`stopped`,堆疊不留資料(R8-24).資料內其後才拒絕之Promise不成為未處理之拒絕: 原生Promise以`onNativePromise`判定(`Promise.prototype.then.call`不拋錯者,含另一執行環境者,R8-23),不以`instanceof`判定.此處之兩個呼叫不改用wsemi`pm2resolve`(2027-01-01): `eachSource`以回傳值分辨是否為原生Promise,`releasePromise`以成功處理取得其後解析出之來源並銷毀;`pm2resolve`兩者皆不提供.只標記拒絕者用`pm2resolve`(R9規則8).
6. 瀏覽器端之stream polyfill沒有`destroy`,以`destroyStream.mjs`補上(Node沿用內建者).
7. 來源暫無資料時以事件等待而不反覆讀取(R8-18);使用端未讀取時,緩衝已滿即停止取用資料(R8-20).

**已知界限**: 永不完成之Promise或來源不設時限;以`emitClose: false`建立之來源於失敗時會留下一個不作用之`error`監聽器(沒有`close`可據以移除),且其於等待中被他人銷毀而無錯誤時不發任何事件,無從得知而持續等待;來源只發`close`而不標示已銷毀或已關閉者視為仍可讀;瀏覽器端之stream polyfill沒有`dataEmitted`,已被讀走一部分者無從得知而照讀其餘;讀出後以`unshift`放回者亦視為已被讀走(Node不區分).

**盤點指令**:
- `git grep -n -e "\.on(" -e "\.once(" -e "removeListener(" -- src/JsonStreamStringify.mjs`(所加之監聽器須各有移除)
- `git grep -n -e "emit('error'" -- src`(序列化端應為0,只經`destroy`)
- `git grep -n -e "\.shift(" -e "\.unshift(" -e "\.splice(" -- src`(應為0)
- `git grep -n -e "instanceof Promise" -- src`(只作為免讀`then`之捷徑,不得據以判定是否為原生Promise)

## R9 解析端之鍵,過濾設定,選項與錯誤訊息

**規則**:
1. 物件成員與`header`,`footer`之物件一律以自有屬性寫入,各種寫法之鍵與`JSON.parse`之結果相同(含鍵之次序與原型),不因此退回`JSON.parse`.站點: `JSONStream.mjs`之`onToken`(寫入前)與`setHeaderFooter`.
2. `null`: 物件模式之串流不能以`data`送出`null`,預設略過;`opt.withKey`為`true`時每個值以`{ key, value }`送出(根值之`key`為`undefined`).
3. `filter`: 未給(`undefined`,`null`)為`'$*'`;`[]`為根值(含`0`,`''`,`false`);元素`''`為空字串鍵;其餘給了而無效者同步拋固定訊息.陣列以`Array.isArray`判定並取副本.
4. `opt`以wsemi之`getOptReader`讀取: 非一般物件或鍵無效視為未給,`debug`為`true`時提示而不含輸入值.
5. `parse`與`parseByStream`之非字串輸入以`invalid str: must be a string` reject.
6. 錯誤訊息不含輸入之字元,只含位置: 整份輸入之UTF-8位元組位置(自0起),字元錯誤為該字元,其餘為該token之最後一個位元組,不受分段影響,亦不受其前之多位元組字元是否完整影響(R9-12).`parse`之訊息固定,`parseByStream`退回`JSON.parse`者(R6)同此固定訊息而不含位置.
7. 片段: 字串與`Uint8Array`(以wsemi之`isu8arr`判定,以同一記憶體區段包成`Buffer`)以外者發固定訊息之`error`而不含輸入值(R9-13).
8. 正則一律自`lastIndex`為0起比對,比對後還原使用端之`lastIndex`(R9-14);過濾函數回傳thenable者以固定訊息報錯,其拒絕不成為未處理之拒絕(R9-15): 報錯之前以wsemi`pm2resolve(() => r)()`標記而不等待,只有`then`之物件其`then`不被呼叫.盤點: `git grep --untracked -nE "onNativePromise\(|pm2resolve\(" -- src`命中4處(2027-01-01): 定義1,`JsonStreamStringify.mjs` 2(維持,理由見R8規則5),`JSONStream.mjs` 1(`pm2resolve`).
9. `destroy()`之後(含於`data`等處理函數內)不再處理同一片段之其餘內容與其後之輸入,只發`close`(R9-16).
10. `write(chunk[, encoding][, callback])`與`end([chunk][, encoding][, callback])`之回呼於呼叫後以`null`或`Error`呼叫一次;`encoding`不使用;`end(undefined)`與`end(null)`為未給片段(R9-17).

| 訊息 | 時機 |
|---|---|
| `Invalid JSON (Unexpected character at position N)` | 詞法錯誤 |
| `Invalid JSON (Unexpected token at position N)` | 結構錯誤 |
| `Invalid JSON (Unexpected number at position N)` | 不合JSON文法之數字 |
| `Invalid JSON (Invalid UTF-8 character at position N)` | 無效之UTF-8位元組 |
| `Invalid JSON (Unexpected end of JSON input)` | 輸入提前結束 |
| `Invalid JSON (Unexpected chunk: must be a string or Uint8Array)` | 片段之型別不符 |
| `invalid filter: a function must not return a Promise` | 過濾函數回傳thenable |
| `stream has ended or was destroyed: the input is ignored` | 只交予`write`,`end`之回呼,不發事件 |

**已知界限**: `end()`之後同一時刻之`write`仍不發事件,只由回呼告知;無背壓(`write`之回傳值只反映是否暫停).

**盤點指令**: `git grep -n -e "fail(" -e "stop(" -e "setOwnKey(" -- src/JSONStream.mjs`

## R10 src之匯入範圍

**規則**: `src`只匯入相對路徑,Node內建模組與`package.json`之`dependencies`(自有套件帶入之第三方套件須確為正式相依);`process`,`Buffer`,`setImmediate`等不得當全域變數使用,須自內建模組匯入,建置時才會帶入瀏覽器端之polyfill.`from2.ctor`所得之建構函數有無`new`皆可呼叫.陣列來源以索引取出.

**驗證**: 除測試外,改相依時以[只複製正式相依之乾淨夾]匯入`src/WJsonStream.mjs`,並攔下解析到夾外之路徑(上層資料夾之`node_modules`會補上缺少者而驗不出).
