# 規則帳本

本檔為套件設計與開發階段之規則帳本(藍圖),為要求程式碼須長成什麼樣,或由規格產出之測試(項目/說明/流程)有哪些,包含軸、單一擁有者、已知限制、破壞性變更紀錄,以及對應是哪些測試檔案或指令等,由agent自行編列、擴充與維護.當前已做到哪些記於`sgud/state/state.md`.過長時依類型拆為`rulebook_<類型>.md`,本檔只留索引.

本套件定位: 以串流解析與產生JSON之工具(`parse`/`stringify`、`parseByStream`/`stringifyByStream`、`createParseStream`/`createStringifyStream`),並可於web worker內執行`parse`/`stringify`.原始碼為五個移植檔(into-stream、from2、JSONStream、through、json-stream-stringify)加上`WJsonStream.mjs`之包裝.

## 索引

| 規則 | 內容 | 測試檔 |
|---|---|---|
| R1 | 分塊與字元邊界(不切開UTF-16代理對) | `test/unit-parse-chunk-boundary.test.mjs` |
| R2 | stringifyByStream與createStringifyStream之輸出須與JSON.stringify逐位相同 | `test/unit-stringify-parity.test.mjs` |
| R3 | 截斷與無效輸入之失敗通道(parse、parseByStream、createParseStream) | `test/unit-parse-invalid.test.mjs` |
| R4 | parse/stringify使用wsemi之j2o/o2j(含打包體積) | `test/unit-parse-invalid.test.mjs`、`test/unit-stringify-parity.test.mjs` |
| R5 | 移植碼之範圍、已做之修補點、不改之站點與理由 | (R1至R3之測試) |
| R6 | parseByStream退回JSON.parse之條件(jsonparse無法精確處理之文字形式) | `test/unit-parse-invalid.test.mjs`(R3-12)、`test/unit-parse-chunk-boundary.test.mjs`(R1-4) |
| R7 | 測試之配置與對拍規則 | 全部 |

破壞性變更紀錄: 見`README.md`之〈Breaking changes〉(自1.0.95起之未發布變更,共7項)與〈Differences from JSON.parse and JSON.stringify〉(刻意保留之差異).

## R1 分塊與字元邊界

**規則**: 任何把字串切塊再轉為UTF-8位元組之處,塊邊界不得落在UTF-16代理對中間(切開之半個代理對於`Buffer.from`時成為U+FFFD,字元損壞而仍成功回傳).僅以UTF-16碼元運算判定(高代理`0xD800-0xDBFF`後接低代理`0xDC00-0xDFFF`),不依賴`TextEncoder`/`TextDecoder`,故Node與瀏覽器(含web worker)行為相同.Buffer片段(位元組)之跨片段多位元組字元由jsonparse之`temp_buffs`處理,不在此規則內.

**盤點指令**:
- `git grep -n "\.slice(" -- src/intoStream.mjs`
- `git grep -n "Buffer.from(" -- src/JSONStream.mjs src/intoStream.mjs`

**站點全集與判準**:

| 站點 | 判準 |
|---|---|
| `intoStream.mjs`字串分支之`input.slice(0, n)` | 已套: 塊尾為高代理且下一碼為低代理則少取一碼(`size`為1時多取一碼) |
| `intoStream.mjs`同分支遇Buffer輸入之位元組切分 | 刻意不套: jsonparse處理跨片段多位元組字元(測試R1-9逐位元組切分驗證) |
| `intoStream.object`、迭代器/非同步迭代器/Promise分支 | 刻意不套: 片段由呼叫端提供,物件模式不分塊 |
| `JSONStream.mjs`之`parse`寫入端收到字串片段(`stream.write(string)`) | 已套: 結尾高代理暫存於`carry`併入下一片段;下一片段為Buffer時單獨寫出(轉U+FFFD);結束時仍暫存者單獨寫出 |
| `WJsonStream.mjs`之`parseByStream` | 經`intoStream`已套;含孤立代理者改走JSON.parse(R6) |
| `JsonStreamStringify.mjs`之`processReadableString`(stringify之Readable字串模式值,每塊為Buffer) | 已套: 以`StringDecoder`解碼(多位元組字元被切在兩塊之間時暫存前半,結尾殘留不完整位元組轉U+FFFD);原版各塊獨立`toString()`(外審發現,測試R2-13) |

**測試對應**: `unit-parse-chunk-boundary.test.mjs` R1-1(20000個補充平面字元等9種長度)、R1-2(跨第1個分塊邊界之61個位移)、R1-3(跨多個分塊之密集字元)、R1-4(隨機長字串含孤立代理,與JSON.parse對拍)、R1-5(對拍自驗: 重現舊缺陷之突變須被語料抓到)、R1-6與R1-7(`intoStream`每塊為合法UTF-8與小size案)、R1-8(createParseStream字串片段任意切點)、R1-9(Buffer片段任意位元組切點;完整JSON後多一個孤立高代理須報錯)、R1-10(代理對之碼元邊界: D800/DC00、DBFF/DFFF、D7FF、E000,逐碼元片段)、R2-13(stringify之Readable值)。`intoStream`與`JSONStream`以位元遮罩`(c & 0xFC00) === 0xD800`(高代理)與`=== 0xDC00`(低代理)判斷,邊界由R1-7之表與R1-10逐碼元驗證。

**已知限制**: 孤立代理無法以UTF-8表示,串流路徑(`createParseStream`)會轉為U+FFFD;`parseByStream`以R6退回JSON.parse而保留。

## R2 stringify與JSON.stringify之一致性

**規則**: 在`JSON.stringify`有定義之輸入上,`stringifyByStream`(含`stringify`)與`createStringifyStream`之輸出須與`JSON.stringify`逐位相同: 頂層原始值經`o2j`(不手拼字串)、字串跳脫取`JSON.stringify`之結果(含孤立代理跳脫為小寫十六進位、不多跳脫U+007F至U+009F與U+2028等)、`NaN`與`±Infinity`為`null`、物件成員之`undefined`/函數/Symbol略過、陣列內為`null`、空字串鍵須輸出、`toJSON(key)`接收鍵名(成員為鍵、陣列元素為索引字串、根為空字串)、`Number`/`String`/`Boolean`包裝物件取原始值。

**刻意與JSON.stringify不同(逐條)**:
1. 頂層`undefined`、函數、Symbol回傳`''`(`JSON.stringify`回`undefined`;`''`為既有約定,既有測試釘住)。
2. 值為Promise/thenable(含`toJSON`回傳者)時等待其結果,值為Readable stream時讀取其內容(串流特性,測試R2-10、R2-14;`JSON.stringify`對Promise輸出`{}`)。
3. 無遞迴深度限制(以堆疊迭代)。
4. 序列化失敗(循環參照、BigInt、`toJSON`拋錯)`stringifyByStream` reject(含根值`toJSON`拋錯,不同步拋);`stringify`不reject而回`''`。
5. `Object(1n)`(包裝BigInt)輸出`{}`(`JSON.stringify`拋錯,不在對拍範圍);跨realm(如iframe)之`Number`/`String`/`Boolean`物件與`toJSON`函數因`instanceof`不成立而不辨識。
6. `createStringifyStream`仍只收物件或陣列,其餘同步拋錯(頂層原始值由`stringifyByStream`處理)。

**盤點指令**:
- `git grep -n "key !== undefined\|toJSON\|instanceof Number\|JSON.stringify" -- src/JsonStreamStringify.mjs`
- `git grep -n "o2j\|JsonStreamStringify" -- src/WJsonStream.mjs`

**站點全集與判準**(`JsonStreamStringify.mjs`):

| 站點 | 判準 |
|---|---|
| `escapeString`、`quoteString` | 已改: 取`JSON.stringify(string)`(去頭尾引號);原版為json2之跳脫表 |
| `addToStack`之`toJSON`呼叫 | 已改: 傳鍵名 |
| `addToStack`之包裝物件展開 | 已加: Number/String/Boolean(`instanceof`,同一realm) |
| `addToStack`之`typeof ... === 'symbol'` | 已改: 檢查`realValue`(toJSON/replacer之結果),原版檢查原值 |
| `addToStack`之鍵名輸出條件 | 已改: `key !== undefined`(原版`&& key`漏空字串鍵) |
| `cycler`、`path`、`replacerFunction`之`key \|\| index` | 刻意不改: 本套件建構時`cycle=false`、不傳replacer,不執行 |
| `processPrimitive`之非有限數與BigInt | 不改: 原已正確(`null`/拋錯) |
| `processReadableString`之`escapeString` | 隨`escapeString`改,串流特性保留(R2-10) |

`WJsonStream.mjs`: `stringifyByStream`之原始值路徑(`data === null || typeof data !== 'object'`)走`o2j`;物件路徑以`new JsonStreamStringify`;建構同步拋錯轉reject;一律回傳Promise。

**測試對應**: `unit-stringify-parity.test.mjs` R2-1(頂層原始值表)、R2-2(空字串鍵)、R2-3(toJSON鍵名)、R2-4(包裝物件與略過規則)、R2-5(跳脫)、R2-6(刻意差異與reject)、R2-7(stringify)、R2-8(隨機10000例,三個函數對拍)、R2-9(語料鑑別力: 六種植入差異皆被抓到)、R2-10(串流特性保留)、R2-11(原始值不起串流,於同一微任務序內完成)、R2-12(共享參照與真循環)、R2-13(Readable各塊切開多位元組字元)、R2-14(`toJSON`回傳Promise)。隨機語料含共享參照(同一物件出現多處,非循環)與`toJSON`回傳Symbol/undefined。

## R3 截斷與無效輸入之失敗通道

**規則**: `parse`與`parseByStream`對「非空字串但不是合法JSON」(含截斷、尾隨逗號、值缺漏、不合文法之數字、多個根值、僅空白)一律reject(Error),不得回`{}`、`undefined`或部分值;空字串與非字串視為無內容,resolve`{}`(既有約定,兩函數一致)。`createParseStream`於輸入結束時JSON尚未完整、或遇尾隨逗號/值缺漏/不合文法之數字時發`error`事件(只發一次)。

**失敗通道表**:

| 輸入 | parse | parseByStream | createParseStream |
|---|---|---|---|
| 空字串、非字串 | resolve `{}` | resolve `{}` | 不適用(收片段) |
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
| `parser.onError` | 已改: 記`failed`(只發一次、不重複結尾檢查);補空白結算時之字元錯誤改報提前結束 |
| 第3參數`onRoot` | 已加: 每完成一個根值(含假值與null)回呼,供`parseByStream`取整個根值 |
| jsonparse放行而本套件未攔下者 | 刻意不改(D類,見下) |

`WJsonStream.mjs`: `parse`以`j2o`(`returnWithStateAndMsg`)判成敗;`parseByStream`不再以`{"__system__":...}`包裝(輸入之逗號與括號可破壞包裝而使無效輸入通過、null不被送出),改以`onRoot`計根值,須恰一個,0個或多個皆reject。

**已知限制(D類,串流路徑放行,`parse`與`parseByStream`拒絕)**: 多個根值串接;`\u`後含冒號等0x3A至0x3F字元(jsonparse之十六進位判斷`n < 0x40`);前導零整數(`007`,jsonparse視為字串);孤立代理轉U+FFFD;`__proto__`鍵(jsonparse以賦值建物件)。`parseByStream`以R6退回JSON.parse而拒絕/保留。純數字且無法精確表示之整數字面值(`12345678901234567890`)於`parseByStream`與`createParseStream`為字串(jsonparse特性,保留大整數ID精度;`parse`為數字),測試R3-10釘住。

**測試對應**: `unit-parse-invalid.test.mjs` R3-1(71個無效/截斷輸入,parse與parseByStream)、R3-2(createParseStream單一error)、R3-3(錯誤訊息為提前結束)、R3-4(合法輸入含` null `)、R3-5(空字串/非字串)、R3-6(分段寫入)、R3-7(前綴對拍)、R3-8(單字元突變對拍)、R3-9(語料鑑別力: 植入「自動補齊未閉合結構並容忍尾隨逗號」之寬鬆實作,同一組前綴與突變語料須有大量案例觀察到差異)、R3-10與R3-11(已知差異釘住)、R3-12(退回JSON.parse之條件)、R3-13(各失敗路徑之錯誤訊息互不相同)、R3-14(BOM開頭須reject)。

## R4 使用wsemi之j2o與o2j

**規則**: `parse`以`j2o(str, { returnWithStateAndMsg: true })`取得成敗(不以預設模式之回傳值判斷,因失敗之`{}`與合法`{}`無從分辨);`stringify`以`o2j`;`stringifyByStream`之原始值路徑以`o2j(data, false, { returnWithStateAndMsg: true })`(失敗reject)。不自寫等價之try/catch。

**打包體積(2026-12-06實測,以`toolg/gDistRollup.mjs`同設定建至暫存夾)**: UMD `w-json-stream.umd.js` 85,169→134,879位元組(+49,710,+58.4%);worker `w-json-stream.wk.umd.js` 180,126→312,754位元組(+132,628,+73.6%)。兩函數各自單獨使用即帶入同一條wsemi診斷模組鏈(`_diagIfAsked`→`getDiag`等),增量不可加;兩者皆不用且保留其餘修正時為80,964與168,982位元組。此為使用j2o/o2j之代價,已回報主控;若改回自寫try/catch只需換`parse`與`stringify`兩處。

**盤點指令**: `git grep -n "j2o\|o2j" -- src`

## R5 移植碼之範圍

**規則**: `src/`內五個移植檔(原專案: into-stream、from2、JSONStream、through、json-stream-stringify)只做下列已記錄之修補,其餘維持原作者寫法(含已知之style與限制),不為「像wsemi」而重寫。自寫之`WJsonStream.mjs`才套用wsemi之函數。

| 檔 | 先前之改寫(依檔頭註解) | 本輪之修補點 |
|---|---|---|
| `intoStream.mjs` | 改為ES module;`from2`改本地檔 | 字串分塊不切開代理對(R1) |
| `from2.mjs` | `readable-stream`改`stream` | 無 |
| `JSONStream.mjs` | 只保留`parse`,依賴本地`through` | 結尾檢查、嚴格化三處、`onRoot`、字串片段`carry`(R1、R3) |
| `through.mjs` | 改寫為ES6 | 無 |
| `JsonStreamStringify.mjs` | 改為本地`stream`/`timers`匯入 | 跳脫、`toJSON`鍵名、包裝物件、鍵名條件(R2);Readable字串模式以`StringDecoder`解碼(R1) |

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
| `__proto__` | jsonparse以賦值建物件,改設原型或遺失該鍵 |

**不使用**: lookbehind(舊版Safari不支援語法而整包失效)。

**盤點指令**: `git grep -n "rxLoneSurrogate\|rxRiskyText" -- src`

**測試對應**: R3-12(每一條件各有斷言)、R1-4(隨機含孤立代理)、R3-1(無效輸入)。

## R7 測試之配置與對拍

- 測試檔前綴`unit-`(皆為純函式與stream,不起server);既有`parse.test.mjs`等六檔為舊命名,保留不改名。測試輔助放`test/tools/`(`fuzzJson.mjs`: 固定種子之隨機字串/值/JSON文字產生器,字元一律以數字碼點產生;`parity.mjs`: 與JSON.parse、JSON.stringify之對拍比對函數)。
- 對拍之種子固定(R2-8、R2-9用20261206,R1-4用7,R3-7用31,R3-8用32),語料須自證鑑別力: R1-5、R2-9、R3-9各以植入之差異驗證同一語料抓得到。
- 修前紅: 以只複製檔案之鏡像根(修前`src/`加新測試),`npx mocha --no-parallel`逐檔跑;載入失敗與斷言失敗分列。
- 全套指令: `npm test`(`mocha --parallel "test/*.test.mjs" --timeout 180000`);無e2e、無外部連線;瀏覽器端以建置出之UMD於Playwright自帶之headless shell實測(一次性,未入測試)。
- 改動範圍 → 測試檔: `intoStream.mjs`/`from2.mjs`→R1;`JsonStreamStringify.mjs`→R2;`JSONStream.mjs`/`through.mjs`→R1、R3;`WJsonStream.mjs`→全部。皆為非瀏覽器測試,一律全跑。
