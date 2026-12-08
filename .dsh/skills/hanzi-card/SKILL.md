---
name: hanzi-card
description: 在「系统汉字」库为一个汉字建卡或补卡（部头、二级字根、三级族字）：定位原稿段落、切字形图、写 JSON 卡、跑全部校验、支持多 agent 并行建整部。当主人说「建某字」「补某部」「把某字加进去」「这字怎么落点」时使用。
whenToUse: 主人要求新增/修订字卡、续建某一部、给族表补字、修落点或释义时；也用于回答「某卡为什么这样写」的溯源，以及把一部拆给多个 agent 并行建卡。
---

# 建汉字卡：可并行的标准产线

目标：原稿怎么写的，卡就怎么落；一步一验，不靠事后补救。
**卡是产物，原稿是唯一真源；任何一栏都不许自己发挥。**

全流程分两段：**单卡手艺**（§1–§7）与**并行产线**（§8 核验、§9 拆单/合并）。
一个人建一张卡只走 §1–§8；建一整部、或要几个 agent 同时做，就加 §9。

## 0. 开工前必读（按序，别跳）

1. `AGENTS.md` —— 硬规则（知识只走 pkc、禁手改 knowledge/、中文、结论先行）。
2. `memory/OPERATING.md` —— 主人授权范围（日常建卡不必再问；删知识、改旧正文/边界、重组主题要先说明）。
3. `memory/CURRENT.md` 顶部 —— 当前进度与最近提交。
4. `memory/HANDOFF.md` §一（产线）、§二（八类错误）、§三（待办）。
5. `prompts/exegesis.md` —— 栏序、引文体例、落点铁律（**与本文冲突时以 exegesis 为准**，改完回来同步本文）。

## 1. 判型与选题：这张卡是几级、属于哪部

### 1.1 部号只认原稿编号标题

- 原稿每个部以 `NNN.某部` 开头（如 `308.㒳部`、`309.面部`）。`NNN` 就是 `bus.num`，`某` 就是 `bus.name`。
- 部头字从紧随其后的字头段取：`（异体…拼音）：` 开头、后面接本義/轉義/辯證/音源/字族衍義的那一段。
- **部名与部头字可以不同**（308 部名「㒳」，部头是「兩」）：`bus.name` 用部名，卡文件名、`char`、页面路由用部头字。
- 卷名进 `suoshujuan`：`{"t":"卷","ch":"卷五十四网","label":"卷五十四网"}`（卷名去空格；卷五十四 网 → 卷五十四网）。

### 1.2 源稿从哪来

- 源稿根目录：`D:/字谱智能体/<卷>.docx`；卷名与文件名对照见 `memory/CURRENT.md` 的「书的结构」一条（卷五十四 = `卷五十四  网.docx`，注意文件名里是两个空格）。
- 纯文本缓存：`web/.cache/txt/<卷>.txt`（如 `web/.cache/txt/卷五十四  网.txt`），一行≈一个 docx 段；**行号≠python-docx 段号**，通常只差几个空段。
- 缓存没有或对不上：`.runtime\python\python.exe tools/docx2txt.py <docx>`（stdlib zipfile+正则）。
- **不要 pip 装 python-docx**：venv 里没有、离线装不上；`load_workspace_dependencies` 在本机会 EPERM。要图/段落就自己用 `zipfile`＋`lxml`/正则解析。
- 控制台 GBK：跑脚本前 `$env:PYTHONIOENCODING='utf-8'`，输出重定向到文件再读，否则 `UnicodeEncodeError`。

### 1.3 三级判据

| 级 | 判据（看原稿段落结构） | JSON |
|---|---|---|
| 1 部头 | `NNN.某部` 后第一个字头段，后接本義/轉義/辯證/音源/字族衍義 | `level:1`，全套栏 |
| 2 二级字根 | 部内另一个独立字头段（起法同部头），有自己的本義、字族表；部头卡的 `erji.links` 要挂它 | `level:2`，`parent`／`rootChain` |
| 3 族字 | 只在别人的族表里出现一行（字（异体）＋拼音＋类属＋引文释义） | `level:3`，`parent`，只有 釋義＋聲母擬態＋所属卷 |

- 二级字根**不并入上级族表**，单独成卡、单独挂 erji。
- 讹字/形近字行：**建讹字卡**（2026-11-22 主人定，改旧例「不建卡」）。卡 `level:3`、`noRoot:true`、不挂 `parent`；栏序为 釋義 → 訛字說明 → 聲母擬態 → 所属卷。`ezi` 只写原文组名（如「③形近字“人、乙、八、又”之訛」），不写解释。父卡该行落点整行照录原文，**不加「——」**。行首字若已有正字卡（如 蹞/蟘/㘝/乏），仍按行首字建卡；行首字本身已并作别名、无独立卡的，也建（用行首字或括注里的规范字做文件名，另字入 aliases）。旧部（308 等）历史讹字行未建卡的，列入待办逐步补，不在重做该部时顺手改旧卡。
- 谐声字（三级、非字根）**只有** 釋義＋聲母擬態＋所属卷；不要加 zizu/zixing。

### 1.4 跨部重复字（先查再建）

建卡前先 `glob web/public/cards/<字>.json`：

- 不存在 → 正常建。
- 已存在且 `parent` 就是本行所属字根 → 直接复用，不要重写（改动旧卡属「改旧正文」，要先向主人说明）。
- 已存在但属别部 → **不要擅自改它的 parent**。在交付说明里单列「跨部重复：X 已在 Y 部（parent=Z）」，由主人裁决；本行可暂不建卡，父卡行先照录。

### 1.5 异体/简体一律不单独建卡（2026-11-27 主人定）

**异体字（或体、古字、讹形）与简体字只建索引，不建卡**，全部共用正体那一张卡：

**跨部同形不并卡（2026-12-08 主人定）**：同一个写法挂在不同部/不同字下（「同体异属」），是原稿的错写现象，**不强求统一**——两张卡各自保留、各自索引，不互相删并、也不报成错误。例：匈 既是 囟部二级字根（自有字族），又被列在 匃（丐匄匈𠣏）的括注里，两卡并存即可。反过来说，**同部同属**的重复异体卡仍按下面三条并卡。

**索引同时显示两卡（2026-12-08 主人定）**：被 `ALIAS_PIN` 钉走路由的别名（如 万→萬、庙→廟）仍在检索索引里保留——`build-card-index.py` 把它写进该卡的 `x` 字段，`build-slim-index.mjs` 带进 slim，服务端 `doSearch` 一并匹配并按默认落点排序。所以搜「万」返回 萬 + 丏，搜「庙」返回 廟 + 庿，但 `/card/万` 仍落 萬。

**删卡的三个前提（2026-11-27 主人再定，缺一不删）**：

1. **同部**：该字与正体同属一个 `bus.num`（同一部目/同一字族），不是别部的字；
2. **音义完全等同**：读音全同、所指全同（如 為/爲、守/㝊、龟/龜、恒/恆）；只是音近、义近、或只在某一个义项上相通（如 㽉 hǎn「大盆」与 濫 lán「氾濫」、翊 yì「飛皃」与 翌 yì「明日」）**不能删**；
3. **删了不断链**：没有简体映射指向它（若有，`variants` 要先改指正体），也没有族表行把它当字头。

不满足的**一律保留原卡**，在交付说明里单列「同名/近义但非完全等同，未删」，由主人裁。

**字头括注必须全部入 aliases（2026-11-27 主人三定）**：`head` 形如「字（X Y Z）」时，括注里每个汉字都要进本卡 `aliases` 并建立索引，**不因为这些字另有自己的字头卡而省略**；这些字照样可以另有卡（跨部时按上条不并），两边互链即可。只有说明性括注（如 府（注）、（韓國漢字））除外。

- 异体 → 进正体卡的 `aliases`，页面 `/card/<异体>` 落到正体页；
- 简体 → 进 `cards/variants.json`（`{"简":"正"}`），再由 `build-card-index.py` 生成 root `variants`；
- 已经存在的单独卡（满足上述三前提的）删掉。删之前先把该字补进正体卡 `aliases`——很多字原来只在正体 `head` 括注里、因自有卡而没进 aliases（E030 的「已有独立卡者不入 aliases」），删卡后不补就会断掉别名路由；
- 删前查全库族表行首：该字若被某行当字头（`zizu.groups[].rows[0].split("（")[0]`），删卡会破 `check-rows-cards`，先确认该行归属的正体；
- 简体映射若原本指向被删的卡（如 `缓→緩`、`踪→蹤`），`variants` 要直接改指正体，避免两跳断链；
- 「正体」判据：`head` 不带括注、有原稿本義/字族的卡；`shiyi` 为「（原稿未收释义）」的空壳卡不算卡，发现即删。

## 2. 取原文：先定位段，再抄

### 2.1 五栏照录

- 本義/轉義/辯證/音源（以及头卡的 字族衍義 外框）**逐字照录**，只剥行首标签：`^(本義|轉義|辯證|音源|字形|字族衍義|聲母擬態|所属卷|釋義)[：:]`。
- **不得 `split('：')`**：引文里的冒号是内容（`《集韻》：“乘也，匹也，”`）。
- 一栏多段：按段序合并，段间 `\n`；`text` 与 `paras` 同步（新卡可省 `paras`，全库多数卡没有）。
- 抄完做一次机器比对：卡内 text 与 docx 对应段去空白后**逐字相等**，不是「包含」。
- `tools/check-cols.py` **不存在**（HANDOFF 里是旧记载），别再引用；直接写一次性 diff 脚本比对，或跑 §8 的 verify。

### 2.2 多音又音

- `pinyin` 按原稿读音顺序，多个读音用 `、` 分隔（`朷 mù、dāo、tiáo`；`㙙 máng、lǒng`）。
- 聲母擬態只取**与卡内该行释义/桥句相符的那一读**的首字母，不是机械取第一个。写完自查：`shengmu` 首字母必须等于所取读音的首字母。
- 多读各有独立义项时，橋句/释义按原稿整行照录，不拆分、不合并。

### 2.3 异体与繁简

- 字头括注里的异体，进 `aliases`（除非它自己有独立卡）。
- **异体共用一张卡**（2026-11-22 主人定）：异体不另建卡；`aliases` 收异体，`head` 可保留原稿括注，也可只写本字；`build-card-index.py` 的 `alias-index.json` 会为每个异体建 `/card/<异体>` 路由，页头显本字。
- 繁体/异体到简体的映射**只进** `variants.json` 两张表（§7），不要塞进 `aliases` 混用；**异体不是简化字，不写 variants**。
- `head` 保留原稿括注全形（`兩（𠓜㒳两両）`），不删不改；异体太多影响列宽时按 §5 首格处理。

### 2.4 与 pkc 知识库的边界

- **字卡 JSON 不走 `pkc knowledge-plan`**：它是网页字卡数据，不是 Claim。
- 只有主人明确要求「把这个字的释义/音源录进知识库」时，才按 AGENTS.md 走 `knowledge-plan`（preview → 64 位 hash 批准 → bundle-approve/apply）。
- 不要因为建卡顺手改 `knowledge/**/*.md` 或 `data/knowledge/*.json`。

## 3. 图与资产

### 3.1 字形段怎么切

原稿字形段形如 `（异体…拼音）：[图]、[图]。[图][图][图]𠚑。[图]偭。…`。

- 按「。」分段：句号前的图归当前字头；句号后遇到**单个汉字**标签，前一组的图归这个标签字；段末最后一组归该标签。
- **标注字只有两种去向，一张也不能漏**（主人 2026-11-22 定）：①**参證字**（他部字，本段只借形对照）→ 进卡里的 `cankao` 段，固定放 `bianzheng` 之后（§3.2）；②**谐声字**（本部族表里的字，如 311 的 沔、賓）→ 图移到「相应的谐声字头」：它自己有卡就归自己（沔/01.png 归 沔），本身无卡、只有正字有卡就归正字卡（賓 的 24 图归 𡪛，`extra`「字形（賓）」）。**不要**把谐声字的图留在部头/字根的 `files` 里，也不要在本字卡再列一份 `cankao`（同一张图不进两个字的序列）。
- 标注字若本身无卡（只有正字卡），顺手把它的站内路由指到正字卡：`tools/build-card-index.py` 的 `ALIAS_PIN`（如 `{"賓":"𡪛"}`），否则别名按文件名序先到先得，会落到别部的旧卡（`/card/賓` 曾落到 4 部 𡧎，0 图）。
- **切完必对数**：该段图总数 == 字头 `files` 数 + 各标注字归属图数；差一张就是漏（311 𡧍 段 38 = 14 𡧍 + 24 賓；丏 段 9 = 8 丏 + 1 沔）。
- 图片按出现顺序存 `web/public/glyphs/<字>/NN.png`，`01` 起；同时写 `web/public/glyphs/index.json` 的 `chars[字] = {doc, variants, files}`。
- 段内括注里的单张图（如 308 P331 㒼 异体后那张）不是字形图，跳过；但**不要丢**：它往往是简化字/异体字的字体渲染图，按 §3.6 归位。
- **抽完必须核对**：`files` 数量 == 段落里该组图数；标签字不是本段字头时，不能把它的图并进本字 `files`（见 §3.2）。

现成抽取器 `tools/extract-glyphs.mjs`（零依赖 node）：

```
node tools/extract-glyphs.mjs --doc "D:/字谱智能体/卷五十四  网.docx" --only 面
```
坑：只认 png/jpg/jpeg/webp/gif（**EMF/WMF 静默丢弃**）；单图 >900KB 静默跳过（`--maxbytes` 可调）；每字最多 6 张照片；index 用单行 JSON 写。抽完看 `chars` 条数与 `files` 数，少了就补抽/转格式，不要假装齐了。

**3.1b docx 图片裁剪（2026-11-23 定）**：`word/media/` 里的文件常常只是母图，原稿显示的是裁出的局部——DrawingML 的 `<a:srcRect l t r b>`（千分比）或 VML 的 `v:imagedata croptop/cropbottom/...`。**不按裁剪照抄会把整页扫描（带「64期」「甲3510 一期」这类栏外字）或一长条多形图当字形**（卷八十四 心/朓、卷八十五 蔥 行 570×52 长条即此）。做法：同一个 `<w:drawing>`/`<w:pict>` 块内取裁剪值，按百分比裁原图再存；**照片同样要裁**（卷八十四/八十五 共 34 处，占照片的多数）。零依赖管线见本批脚本 `tools/_tmp_imgs.py`（解析裁剪）+ `tools/_tmp_crop.ps1`（PowerShell System.Drawing 批量裁，EMF 先渲染再裁）。照片裁剪后 sha256 与 docx 原图不同，`audit-photos` 只按「部/段数」对账，不会因此报未落位。

### 3.2 异体图（extra）与參證图（cankao）

- **异体标签**（标签字在本字 `variants` 里，如 兆 的 `涉`）：给该异体单建 `chars[异体] = {doc, variants:"", files:[…]}`，再在本字条目加
  `"extra": [{"char":"涉","label":"字形（涉）"}]`。页面会在本字字形行后按 label 追加这些图，图注数也算进去。
  　**服务端与 SPA 两处渲染都要认 `extra`**：`/card/<字>` 走 `web/server.mjs` 的 `glyphInfo`（认 extra）；站内点字走 `web/public/index.html` 的 `cardBody`（原先只读 `files`，2026-11-22 𡪛 页 0 图即此）。现该函数用 `gxc()` 合并 `files`＋`extra`，并在取字形前 `await GLYPH_P`（`glyphs/index.json` 的加载 promise），否则冷页首点会 0 图且不自动刷新；`app.html`、`test.html` 是同一应用的副本，**改一处必须三处同步**，改完 `node --check` 三份内联脚本（node：`C:\Users\萧磊\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe`）。
- 异体若同时是「段末只借形对照」的參證字，按下列 cankao 写，**不要再挂 extra**（否则页面同图渲染两次；309 面 的 𠚑 即此例）。
- **參證字**（他部字、或本段只借一两形来对照，如 久 借 氒、䚻 借 䍃、309 面 段末的 顏）：不要覆盖该字自己的 `files`，也不要并进本字 `files`。本段那张图另存 `web/public/glyphs/<本字>/cankao/NN.png`（或 `inline/<本字>/cankao/…`），卡里加一栏：

```json
{"key":"cankao","label":"參證字形（氒）","text":"",
 "cimgs":[{"f":"氒/21.jpg","cap":"01"},{"f":"氒/22.jpg","cap":"02"}]}
```

  `cimgs` 的 `f` 相对 `web/public/glyphs/`；可以是字符串，也可以是 `{f,cap}`（cap 是图注）。位置见下条。
- **本部谐声字的图不列 `cankao`**：归该字自己的卡、或它的正字卡（见 §3.1 第 2 条）；`cankao` 只收他部/借形对照的参證字（主人 2026-11-22 裁：311 的 沔 不算參證，删去）。
- **cankao 固定放在 `bianzheng` 之后、`yinyuan` 之前**（验收时按这个位置看，别拖到 `zixing` 后面）。
- **一栏只放一个 `cankao` 段**（verify 的 E011 拦重复段）：一组多字就合成一段，`cimgs` 按原稿顺序排。
- **`text` 一律留空**：不在參證欄写解释、分组说明或来源考订（主人 2026-11-22 明令「不需要解释，删去」）。分组靠 `cap` 标字名，如 `{"f":"𠚑/01.png","cap":"𠚑 01"}`、`{"f":"面/cankao/02.png","cap":"𬍵"}`、末形 `{"f":"面/cankao/01.png","cap":"顏"}`。
- **字体渲染的楷体单字不是古文字形**：方形画布、边缘像素完美、无出土地/器名（如 面 段末「玉+面」、308 的 㒼/01）都是排版字体直出，**删掉，不入 `files` 也不入 `cimgs`**；确需兜底的稀有字另存 `web/public/glyphs/chars/<code>.png`，不进字形序列。

### 3.3 插图（实物照片）

- **插图**＝独立图片段，下一段以「▲」开头（`▲披馬甲的唐三彩`）。归属只看段落区间：`▲` 图注段属于哪个字头的区间，图就归谁。**不许看图猜、不许按最近字头猜。**
- 文件放 `web/public/glyphs/photos/<字>/NN.jpg`；图注照录 ▲ 后文字；**原文没有 ▲ 就留空 `""`**，不许自造（2026-11-22 查出 岡「山脊（日落時分）」、罵「套馬（用套馬桿套住奔馬）」两条自造图注，已清空）。
- 一段两条 ▲（如卷首 `▲半坡氏族網紋酒具   ▲8000年前的網墜`，中间是多个空格）：该段的两张图按前后顺序配这两条注，**不要当一段一条**。
- **卷首图**（第一个部头之前的独立图片段，没有字头区间）：挂**该卷的卷卡**（`cards/卷N名.json`，如 `卷五十五巫`），图注照录 ▲；**不要挂到部头卡**。2026-11-22 主人裁：巫 页只留本字插图（巫覡陶俑），卷首三漆畫从 巫 卡删去、留 `卷五十五巫` 卷卡（exegesis §14.2.4「卷卡插图只收该卷卷首的图」）。卷卡若原本已有卷首图，补全图注、四处同步即可。
- 照片 vs 字形：`max(w,h) >= 200` 的照片进 photos，小图是字形（`tools/extract-photos.py` 的判据；该脚本依赖 python-docx，本机跑不了，逻辑照抄即可）。
- 预处理：四角亮斑水印用 `tools/delogo.py`（只认四角 `mx>=215 & sat<=45` 的亮块，MedianFilter 填充）；白边/黑边要自己裁；EMF/WMF 先转 PNG 再入库。**原稿水印不要大面积擦**（OPERATING）。
- 重复图/错主图：先比 sha256，确认没有第二处引用，再删文件与两处 index 条目。

### 3.4 index.json 的 photos 必须写全路径

`web/public/glyphs/index.json` 有**两处** photos：`chars[字].photos` 与**顶层** `photos` 映射。页面读**顶层**，且会拼 `/glyphs/` 前缀，所以：

```json
"photos": {"兩": [{"file":"photos/兩/01.jpg","caption":""}]}
```

写 `01.jpg` 会 404。`chars[字].photos` 用同形态，保持两处同步。改完**重启服务**（内存缓存 300 秒）。

**还有第三、第四处（2026-11-22 卷五十四缺图的真凶）**：SPA（`web/public/index.html:94`、`app.html:92`、`test.html:94`）另读

- `web/public/glyphs/photos/index.json` → `window.PHOTO[字] = ["01.jpg", …]`
- `web/public/glyphs/photos/captions.json` → `window.CAPS[字] = ["图注", …]`

`index.html:215` 的 `photoBlock` 走 `d.photos || window.PHOTO[d.char]`，路径固定 `/glyphs/photos/<字>/<file>`。所以**加一张插图 = 写四处**：卡 `photos`、`glyphs/index.json` 顶层 `photos`、`photos/index.json`、`photos/captions.json`。只写前两处，服务端渲染页有图、SPA 里没有——卷五十四 5 个字（免/墁/岡/檳/浜）就这样在 SPA 上整年没有图，`罵` 还指向已删的 `01.png`。

- `photos/index.json`：`json.dumps(indent=1, ensure_ascii=False) + "\n"`，**能逐字节 round-trip**，只改自己的键，别整份重排。
- `photos/captions.json`：单行紧凑（`separators=(",",":")`），重写会整行变化（历史文件疑有重复键、体积比重写成的小），可接受，但**只动自己的键**。
- 改完 `verify-card` 的 **E057** 会查这层；整部验收加 `--photo-strict` 把「缺条目/断链」升成 error。

### 3.5 句中形（inline）

- 引文里嵌的古文字，用占位符 `{{<栏>/NN.png}}` 原样插在文字流位置；文件存 `glyphs/inline/<字>/<栏>/NN.png`；section 加 `"gdir":"inline/<字>"`。
- 验收：卡里必须有 `{{`，页面无残留 `{{`，对应 `<img>` 返回 200。
- 一个栏里有多张时按 run 顺序编号；不要把一个占位符放在段末了事。
- **计数器必须跨段落共享**：一栏常跨多段（如 329 爾 的辯證 3 段、12 张句内形），逐段调用替换函数会让第二段又从 `01` 开始，占位符指向错图（2026-11-22 實例：末段误成 `{{bianzheng/01–02}}`，页检图数照样过、图却错）。做法：整栏一个计数器（`counter=[0]` 一路传下去），写完抽一页看 `src` 序列是否 `01…NN` 单调。

### 3.6 括号里的现代字图（2026-11-22 血案）

原稿常把字典里没有的字（多为简化字）用字体渲染成一张小图，塞在字形段或族表行的括号里，例如 `㒼（䓣𦲸<图>mán）` 里的 `<图>` 就是简化字 **𬜯**（29×35、1-bit、240 B），**不是古文字形**。批量抽图只按位置切，会把它排成 01。

- 识别：`max(w,h) ≤ 40` 且 PNG 位深 ≤ 2（或文件 <350 B）→ 几乎一定是字体渲染图；它一旦被写进 `glyphs/index` 的 `files` 或卡的 `gimgs`，`verify-card` 的 **E056** 就告警。
- 处置：
  1. 移到 `web/public/glyphs/chars/<小写hex>.png`（`python -c "print('%x'%ord('𬜯'))"` → `2c72f`），这是服务端 `ext()` 的稀有字兜底，页面 head 的括注会显示成图；
  2. 字符写进 head 括注与 `aliases`（如 `㒼（䓣𦲸𬜯）`）；
  3. 从 `glyphs/index.json` 的 `files` 与卡的 `gimgs` 移除，后面的图**前移重编号**（宁可少一号，不要留空号）；
  4. 简体映射进 `cards/variants.json`（`𬜯→㒼`），重建索引；
  5. 页检：本字字形数减一，`/card/<简体>` 能到本字。
- 同类：`㡭`、`㷉`、`丯`、`弁`、`彻`、`榮`、`毚`、`涅`、`看`、`裼`、`龜`、`𩯋` 等目录里还留着 15 张这种小图（多已不被 `files` 引用）；清理该字时顺带删够不着的小图，别让它们再被索引捡回去。

## 4. 写卡：JSON 骨架

以邻居卡为准抄结构，别自创字段：

- 部头样板：`web/public/cards/兩.json`
- 二级样板：`web/public/cards/㒼.json`
- 族字样板：`web/public/cards/沐.json`（最短）

### 4.1 栏序（全库实际 646:14 的惯例）

`benyi → [erji] → zhuanyi → bianzheng → [cankao] → yinyuan → shengmu → zizu → zixing → suoshujuan`

- `erji` 只在部头卡出现；`cankao` **固定紧跟 `bianzheng`**（主人 2026-11-22 定；老卡此前的 `zixing` 后会判不对）。
- 缺哪栏是原稿没有，不要硬造；全库 335 张 level1 里也有缺 zhuanyi/bianzheng/yinyuan 的——**按原稿**，不要为齐栏补写。

### 4.2 部头/二级

```json
{
 "char": "兩", "head": "兩（𠓜㒳两両）", "pinyin": "liǎng",
 "aliases": ["𠓜","㒳","两","両"],
 "bus": {"num": 308, "name": "㒳"},
 "level": 1,
 "sections": [
  {"key":"benyi","label":"本義","text":"…原稿照录…"},
  {"key":"erji","label":"本部字根","text":"","links":[{"ch":"㒼","label":"㒼（䓣𦲸）"}]},
  {"key":"zhuanyi","label":"轉義","text":"…"},
  {"key":"bianzheng","label":"辯證","text":"…"},
  {"key":"yinyuan","label":"音源","text":"…"},
  {"key":"shengmu","label":"聲母擬態","text":"l「拢离」取「拢」：…（推）。"},
  {"key":"zizu","label":"字族衍義","text":"","groups":[{"title":"①…","rows":[["字（异体）","pinyin","糸","《說文》「…」——短桥",""]]}]},
  {"key":"zixing","label":"字形","text":"","gimgs":["兩/01.png"]},
  {"key":"suoshujuan","label":"所属卷","text":"","links":[{"t":"卷","ch":"卷五十四网","label":"卷五十四网"}]}
 ],
 "photos": [{"file":"01.jpg","caption":""}]
}
```

### 4.3 族字（level 3）

```json
{"char":"緉","head":"緉（䩫）","pinyin":"liǎng","bus":{"num":308,"name":"㒳"},"level":3,"parent":"兩",
 "sections":[
  {"key":"shiyi","label":"釋義","text":"《說文》：“履兩枚也。一曰絞也。从糸从兩，兩亦聲。力讓切。”一雙鞋子。兩股繩帶交合。"},
  {"key":"shengmu","label":"聲母擬態","text":"l「拢离」取「拢」：二縷絞轉，合而為繩（推）。"},
  {"key":"suoshujuan","label":"所属卷","text":"","links":[{"t":"卷","ch":"卷五十四网","label":"卷五十四网"}]}]}
```

**釋義**＝原稿该行去掉「字头＋括注异体＋拼音」后的全文，不缩写、不概括、不补义。
**aliases**＝head 括注里的异体，但**已有独立卡的字不列**（如 滿 有懣卡，就不写 懣）。
**父卡行**：本行若在父卡 `zizu.groups[].rows` 里缺失，按原稿顺序补 `[label,pinyin,cls,quote+"——"+bridge]`；父卡其他行、组题、栏序不动。单 agent 建族字时自己就是 lead，父卡行自己补，不必等 workplan merge（§9.4）。

**讹字卡（形近字/讹字行，2026-11-22 主人定）**：与普通族卡同表，但 `noRoot:true`、不写 `parent`，首栏后插 `ezi`：

```json
{"char":"㒰","head":"㒰（仝全）","pinyin":"quán","bus":{"num":338,"name":"入"},"level":3,"noRoot":true,
 "sections":[
  {"key":"shiyi","label":"釋義","text":"《說文》：“完也。从入从工。全，篆文仝从玉，純玉曰全。”"},
  {"key":"ezi","label":"訛字說明","text":"③形近字“人、乙、八、又”之訛"},
  {"key":"shengmu","label":"聲母擬態","text":"q「亲缺」取「亲」：完合相親，無所缺（推）。"},
  {"key":"suoshujuan","label":"所属卷","text":"","links":[{"t":"卷","ch":"卷五十八兒","label":"卷五十八兒"}]}]}
```

- `ezi` 只写原文组题，不写解释、不写「某字之訛」以外的考订。
- 父卡该行仍是「整行原文、无 `——`」；卡里的 `shiyi` 也是整行原文。
- 行首字已有正字卡（蹞/蟘/㘝/乏/聞/訪/矢/鞭）时，仍按行首字建卡；行首字本身只是正字卡的别名、且没有独立卡的，也建（文件名可用行首字，或括注里的规范字，如 㒰→全、𦠤→腦；另一写法入 `aliases`）。
- 讹字卡不参与 `check-bu` 的 parent 校验（`noRoot`），但 `check-rows-cards` 会查它有没有落点。

### 4.4 `rootChain` / `rootLabel` / `rootLevel`

- 一般省略 `rootLevel`（全库只有 10 张写）。谐声族字**不要**写，免得把谐声字标成字根。
- `rootChain`（可选）：从部头到本字（含本字）的链，如 㒼 `["兩","㒼"]`；族字也可写全链 `["亯","郭","㗥"]`，但不能首尾不符（verify 会 warn）。
- `rootLabel`（可选）：页面上显示的根名；多数卡不写。

## 5. 字族表：四格与桥句（最容易出错）

每行 `[字（异体）, 读音, 类属, 取义落点]`——**新卡四格**。老卡里五格（末格空串）是历史格式，不要模仿、也不要去批量改旧卡。组题与收字**照原稿**，不收空组；两组以上才加 ①②③。

**首格括号只为辨认，太多就省**：首格是第一列，括注太长会把首列撑宽、把读音/类属/落点挤成竖排（2026-11-22 𡪛 列了 10 个异体，12 字宽的首格把整张表挤坏）。异体多到影响列宽时，**首格只录本字、整个括注不录**；异体仍全收在卡的 `head` 与 `aliases` 里，页面标题与别名路由不受影响。三五个异体照录（如 沔（彌濔𣴱湎）、濱（濵𣴩𩕨𨽗））。只删首格括注，该行释义与落点一字不动；旧卡的长括注不顺手批量改，重做该部时按本条处理。

### 5.1 类属

取该字形旁（糸/肉/車/人/口/隹/髟/虫/風/手/衣/木/力/足/目/竹/金/貝/水/心/頁/米/酉/日/土/女/犬/食/魚/禾/毛/玉…）；原稿明写「从X」的以「从X」为准。**不许空、不许 `-`**。

### 5.2 取义落点

格式：`《書名》「原文首句」——短桥`。

**写桥前先答六问（缺一不合格）**：
1. 本组概括义项是哪一面？（照组题）
2. 本字本義/物性是什么？（照正条第一义）
3. 桥的两半分别是哪一半？两半都在原文吗？
4. 本字本義是状态吗？是→若组题只有这个状态，直接写；否则扣组题另一面＋本字状态。
5. 本字是名物吗？有物性可联→搭桥；无从见联→只录原文。
6. 桥里每个成分原文都有吗？没有→删；看不出来→留 E080，不编。

1. 引文只到第一个「。」，**句末句号留在「」内**（`「濯髮也。」`）；`从X聲``某切``臣鉉等曰` 删掉。
1b. **原稿该行没有《書》引文时，落点先用原稿释义原文起头，再「——」接桥**（如 338 鳰：`鷿鷈。潛水鳥類。——潛水而入，沒於波間`；把桥句直接顶到行首不合格）；原稿连释义都没有（兵部 鋲/梹 冒号后空白）才只写桥。细则见 `prompts/exegesis.md` §七.4.4。
2. 桥**一句为限，≤12 字（含末尾标点）**；只点「物象↔本组义项」的契合点，**不作释义、不讲因果**。
3. **新卡桥句末尾不加句号**；旧卡已有的句号不动（全库 8017 条带、3702 条不带，不因句号判错，也不为统一去批量改旧卡）。`check-luodian` 的长度上限**含**标点，所以带句号的旧行要按含句号计。
4. 禁用因果/解释连词：`故／所以／因此／因而／從而／可見／這是／稱為／表示`。**按子串拦**：「可見」二字连写就中（`微不可見`、`形不可見` 都会被 `check-luodian` 判 F5），改说「目不及見」「形皆隱沒」。
5. **不复述**：不与釋義原文连续 ≥5 字重合、不复述组题（≥5 字）、不复述声母栏的动作与用语。
6. **专名与名物分开**：人名/地名/水名/国名/姓氏/女字等专名，只录原文，不搭桥；草名/木名/兽名/玉名/器名等名物，**若原文已给物性、可与本组概括义相接，仍须搭桥**（2026-11-22 主人定，见 `prompts/exegesis.md` §七.4.1/§十八）；只有原文仅给训释、无从见联者才留原文。音译字只写 `音譯字，只取其音。`
7. 讹字组整行照录原文，**不加「——」**；该行仍要建讹字卡（§4.3），卡 `noRoot:true`、带 `ezi`。
8. 不得出现「借聲／借音／借其聲／借其音」（音译外）。
9. 名物无义理可释者，只录原文；不要硬写「取聲」「于義無取」。

正例（307 木部，4–6 字）：`——以水沃髮`、`——小雨如沐`、`——蟬吸樹汁`、`——以刀治木`。
反例（308 初稿，后已改）：
- ✗ `《說文》「履兩枚也。」——履成雙而耦，故以兩計。`（因果＋复述）
- ✓ `《說文》「履兩枚也。」——履必成雙。`
- ✗ `《漢書注》「車一乗曰一兩」——輪轅兩兩相耦，故車以兩計。`
- ✓ `《漢書注》「車一乗曰一兩」——一輿承雙輪。`

**10. 桥必须扣两头（2026-11-22 主人判第一轮不合格后定）**：判据见 `prompts/exegesis.md` §七.4.3。操作上：一头是**本组概括义项**（照组题），一头是**本字本義/物性**（照正条第一义）；只写一头、或加原文没有的成分，都不合格。状态、感觉、名物三类按 §七.4.3 的例外处理。桥里每个成分都要有原文根据；看不出来只录原文留 E080。
- 判例（未部组题「多指昏暗、不明」）：妹 `——同胞多而難辨`；鮇 `——潛於暗穴`；𩎟 `——一入色淺`；㭑 `——枝密成陰`。
- 做法：先读該行《說文》/注疏里的「所以然」；没有分析再看物性；**看不出来就说看不出**，宁可只录原文留 E080 warn，也不许拿释义表面凑一句。

**11. 谐声字的桥一般走「比喻义」，不落声旁本义（2026-11-22 主人判 313 初稿）**：声旁在本字里贡献的是**被比喻的那一面**（形貌、情状、抽象义），不是它当实词的本义。桥的主语必须是**本字所指之物**；声旁只给性质，**不把声旁的本体（刀、刃、水、川）搬进桥**。
- 错例（巟部，主人判错）：`荒——水退草生`、`詤（谎）——川聲如夢`——「水退」「川」是声旁 巟 的本体，荒、詤 的义项里没有这个实物；桥应写「淹地草蕪」「夢語無憑」这一面。
- 错例（亡声）：`——刃過無痕`、`——刃走偏鋒`——把 亡 的本義「刀刃加短豎」当刀写；亡 声字取的是「细不可见／無」这一面。
- 正例（亡声，非本批字）：肓 `深處無形，藥所不及`、衁 `肉中赤液，隱而不見`、忙 `事迫心促，無片刻寧`、㠵 `巾覆其面，目不及見`、氓 `無業無籍，流徙四方`。
- 自查：桥里的名词/动作若只在声旁本义里成立（刀刃、血流、刃光、川、水退），却不出现在本字义项里，就是写错了声旁；回到「本字义项 → 本组概括义 → 声旁的比喻面」这条链上取。
- 例外：本字义项本身就是那个实物或状态时，写实/直说不算错（如 鋩＝刃端、硭＝芒硝结晶），但要落在「尖利／结晶」这一面，不照抄声旁释义。

**12. 三步取桥（2026-11-22 定）**：
1. **本字指什么**：读正条，用一句大白话说清（不是抄释义词）。
2. **本组共哪一面**：读组题，提炼这一组共有的抽象性质。
3. **同构在哪**：问「本字所指之物，哪一点上具有这个性质」，答案就是桥；只写这一点，≤12 字。
4. **两头核对**：写完后自问：桥里有没有本组概括义项的那一面？有没有本字本義/物性？缺一头就重写；多出原文没有的成分就删。
- 若本字义项本身就是那个状态，直接写这个状态，不硬造比喻。

## 6. 声母拟态

- 取**今读拼音首字母**；z/c/s 归 zh/ch/sh。零声母**据实写实际首字母**：y 开头的写 `y「零聲母」不系：…（照實）`（如 有 yǒu），w 开头的写 `w「零聲母」不系：…（照實）`（如 未 wèi）；**不得一律写 y**（主人 2026-11-22：「未的声母是 W 不是 Y，要据实写，不能草率」）。`verify-card` 的 E061 只查「前缀是 y/w 且与拼音首字母一致」。
- 组名只有两组：`g 隔估 k 口控 h 豁活；j 聚决 q 亲缺 x 续消；b 闭剥 p 拼辟 f 附分 m 蒙末；d 囤动 t 涂突 n 纳弄 r 柔锐 l 拢离；zh/z 凿总 ch/c 刺持 sh/s 失收`。**当前全库用 j「聚决」**，不要自造 j「夹卸」。
- 取项**只能取组名两字之一**（拢离→拢 或 离），不得写「取聚拢」。
- 必须落到该字的物性，句末标 `（推）`；确实无关写 `不系：…（照實）`。
- 格式硬约束（check-bu / verify 的正则）：`^((?:[a-zA-Z]{1,2}|零)「[^」]+」(取「[^」]」：|不系：)|不取義：)`。
- 与桥句分工：桥句讲「物象→本组义」，声母讲「音→物性」，两栏不要用同一句、同一组词。

## 7. 简体索引

每部建完，把该部头字与族字里的**规范简化字**写进 `web/public/cards/variants.json`（`{"简体":"繁体"}`，单行紧凑 JSON；root 那份 `web/public/variants.json` 由 `build-card-index.py` 生成，**不要手改**）。
再跑 `tools/build-card-index.py`，逐个 `/card/<简体>` 验 200 且页头显繁体。没简化字就不加。

**别手列，用工具扫**（手写必漏：2026-11-23「辄/计/诹/鲰/亵/絷」六字漏了，主人报「简化字没有建立索引」）：

```powershell
$env:PYTHONIOENCODING='utf-8'
.runtime\python\python.exe tools\check-variants.py --bu 371-379   # 缺哪些 简→繁，只报不改
.runtime\python\python.exe tools\check-variants.py --apply        # 确认后写入（跳过黑名单）
.runtime\python\python.exe tools\build-card-index.py              # 同步 root variants、index、alias-index
```

- 工具用 Windows `LCMapStringW`（T→S）算简体；`BLOCK` 里记 LCMap 的错映射（坰→垧、牪→瘪、戉→钺…），`--apply` 会跳过并在输出里列出。
- 撞车（同一简体对应多个繁体，如 棂←櫺/欞、馍←糢/饃）留规范正字那一个。
- 别名来源（`--aliases`）默认不扫：旧卡 aliases 有脏数据（把《玉篇》引文逐字拆成别名），会造出「丽→廝」这类错映射。

**异体路由**：异体不另建卡，收进本字卡 `aliases`；`build-card-index.py` 写 `alias-index.json`，`/card/<异体>` 302/200 到本字。`variants.json` 只收简→繁，不收异体（异体不是简化字）。

## 8. 核验：把错误变成可自修的报告

### 8.1 一条命令跑全

```powershell
$env:PYTHONIOENCODING='utf-8'
# 单卡/多卡
.runtime\python\python.exe tools\verify-card.py 緉 輛 --expect .tmp-expect.json
# 整部（含 zizu 成员）
.runtime\python\python.exe tools\verify-card.py --bu 兩 --expect .tmp-expect.json --page
# 只验文件（试跑/并行工人自检）
.runtime\python\python.exe tools\verify-card.py --file web/public/cards/緉.json
# 机器可读报告
.runtime\python\python.exe tools\verify-card.py --bu 兩 --json .tmp-verify.json
# 整部验收：插图四清单（含 SPA 两处）缺条目/断链直接算 error
.runtime\python\python.exe tools\verify-card.py --bu 兩 --photo-strict
```

- `--expect` = `{字: 原稿整行}`，用来核对族卡釋義是否整行照录；用 `tools/make-charmap.py --bu 兩 --expect .tmp-expect.json` 生成。
- `--page` 需要服务在 8099；`--alias-pages` 会顺带验简体/异体路由。
- `--photo-strict` = 把 E057 的「SPA 缺条目/断链」从 warn 升成 error；**整部验收必须带**，否则缺图不会拦。
- 退出码：有 error 为 1，只有 warn 为 0。

### 8.2 报告怎么读

JSON 结构：

```json
{"tool":"verify-card","version":1,"generated":"…",
 "scope":{"bu":"兩","cards":49},"verdict":"pass",
 "counts":{"error":0,"warn":0},
 "issues":[{"code":"E070","severity":"error","card":"緉","where":"shiyi",
            "message":"釋義不是原稿整行","hint":"…","evidence":"…"}]}
```

每条 issue 都有：`code`（稳定可 grep）、`severity`、`card`、`where`、`message`、`hint`（怎么改）、`evidence`（证据片段）。
**自修循环**：跑 → 只按 `hint` 改 → 再跑，直到 `RESULT PASS · error 0`；warn 要么修掉，要么在交付说明里逐条解释。

### 8.3 错误码表（按域分组）

| 段 | 码 | 含义 |
|---|---|---|
| 文件/字段 | E001 | 缺卡或 JSON 坏 |
| | E003 | 顶层字段缺失（char/head/pinyin/bus/level/sections） |
| 栏 | E010 | 栏缺失或栏序不对 |
| | E011 | 栏重复 |
| | E012 | 族卡首栏不是 shiyi |
| | E013 | 族卡带了 zizu/zixing |
| | E014 | 釋義为空 |
| 世系 | E020 | parent 缺失/无卡/链到不了部头 |
| | E021 | rootChain 不像 `[部头,…,本字]`（warn） |
| 别名 | E030 | head 括注字未入 aliases |
| | E031 | alias 自己有卡（抢注，warn） |
| 字族 | E040 | 组题为空 |
| | E041 | 空组/无 groups |
| | E042 | 行不是 4 格 |
| | E043 | 类属为空 |
| | E044 | 首格为空 |
| | E045 | 多组但组题无编号（warn） |
| 图 | E050 | 字形文件缺 |
| | E051 | gimgs 与 index files 数不符 |
| | E052 | inline 占位符指向不存在的文件 |
| | E053 | 插图文件缺 |
| | E054 | chars[].photos 与顶层 photos 不同步 |
| | E055 | 顶层 photos 不是 `photos/<字>/…` 全路径 |
| | E056 | 字形图疑为现代字/符号（≤40px 且 ≤2-bit，或 <350 B；warn） |
| | E057 | SPA 两清单（`photos/index.json`、`photos/captions.json`）与顶层 photos 不一：缺条目/断链/图序/图注（缺条目与断链在 `--photo-strict` 下为 error，其余恒 warn） |
| 声母 | E060 | 声母缺失/格式不符 |
| | E061 | 声母首字母与 pinyin 不符 |
| | E062 | 取项不在组名两字内 |
| 释义 | E070 | 釋義不是原稿整行（需 --expect） |
| | E071 | 釋義带字头+拼音（warn） |
| 落点 | E080 | 行内无「——」且不是音译/讹字 |
| | E081 | 讹字组落点带「——」 |
| | E082 | 引文未以」收尾 |
| 页面 | E090 | 页面打不开/非 200 |
| | E091 | 图注数与字形+參證+插图数不符 |
| | E092 | 页面残留 `{{` |
| | E093 | 图片 404 |
| | E094 | 别名页非 200 |

### 8.4 其他校验工具（按需，不要重复跑全库）

| 工具 | 查什么 | 何时跑 |
|---|---|---|
| `check-bu.py <部>` | 部内成员是否都有卡、parent/level/首栏/别名/声母格式 | 整部合并后必跑 |
| `check-rows-cards.py --bu <部>` | 族表逐行是否有卡或别名路由（含讹字行）；缺卡 exit 1 | **每部建完必跑**；新部应为 `RESULT PASS · missing 0` |
| `check-ezi.py` | 讹字组是否混入「——」 | 有讹字组时 |
| `check-cardhygiene.py` | 栏文是否残留「本義：」等标签、zizu.text 是否等于组题 | 每次 |
| `check-luodian.py <部…>` | 桥句长度/连词/复述（F1–F8） | 新卡严格模式必跑 |
| `check-shiyi.py` | 全库族卡釋義 vs 原稿（需 `.tmp-charmap.json`） | 整部合并后 |
| `check-section-source.py` | 每卡正文栏（本義/轉義/辯證/音源/釋義）是否取自「所属卷」原文：A 部头/二级整段在别卷（张冠李戴，退出码 1）、B 三级见别卷（多属卷标问题）、C 全库找不到（早期改写） | 批量脚本改过正文后、或怀疑某卡串了别字时 |
| `card-audit.py` | **审校指纹**：`stamp` 把当前卡记为已审（基线 `data/card-audit.json`），`check` 列出与基线不符的卡（改/增/删，退出码 1），`stamp --only 字,字` 只盖审过的一批 | 每批改卡之后、每次提交之前；有改动先列给主人复核再盖章 |
| `check-aliases.py` / `check-head-alias.py` | 别名缺口/该建未建 | 抽查 |
| `check-family.py` / `check-groups.py` / `check-prefix.py` | 族表/组题/栏文重复前缀单点检查 | 抽查 |
| `check-photos.py` | 有图无注/空图注统计 | 图片批次后 |
| `tools/audit-photos.py --doc <卷.docx>` | **全卷插图总账**：逐部数原稿独立图片段 vs 该部各字 photos，列未落位/断链/自造图注 | 整卷收尾必跑 |
| `tools/check-spa-render.mjs <字…>` / `--buses 371-379` / `--all` | **站内 SPA 渲染体检**：stub DOM 跑 `index.html` 的 `cardBody`，抓「整页只报 `(s \|\| "").replace is not a function`」这类 verify-card 抓不到的数据形状错（典型：族表行多包一层，`row[3]` 是 list） | 每部建完、页检前必跑；新部 `bad 0` |
| `check-cards.py` | 全库结构总量（有历史欠账，不当新卡闸门） | 只看新卡有无新增类型 |
| `check-variants.py [--bu 371-379] [--apply]` | **简体索引缺口**：LCMapStringW 把卡字转简体，列 `variants.json` 缺的 简→繁、黑名单错映射、撞车 | **每部建完必跑**（新部 `missing 0`）；`--apply` 后重跑 `build-card-index.py` |

### 8.5 页面核验

- `/card/<部头>` 的 `<figcaption>` 数 = `chars[本字].files` 数 + `extra[]` 各字 files 数 + `cimgs` 数 + 顶层 `photos` 数。
- **两种渲染都要看，只 curl `/card/<字>` 会假通过**：`/card/<字>` 是服务端渲染（`web/server.mjs`，认 `extra`），站内点字走 SPA（`web/public/index.html` 的 `cardBody`）。2026-11-22 𡪛 就是「curl 24 图、浏览器 0 图」：SPA 当时只读 `files`、不认 `extra`，页头只剩「（字形库未收本字古文字形）」。认定页检通过，必须两条都实测；SPA 那条至少用真实 `glyphs/index.json` 跑一遍 `gxc(字).length`，并确认 `/` 返回的 HTML 里带 `gxc`。
- **SPA 整页报错有机器闸门**：`node tools/check-spa-render.mjs --buses <部号段>`（或 `--all`）用 stub DOM 真跑 `cardBody`，`bad 0` 才算过。2026-11-23 宿 就是族表两行被多包一层（`row[3]` 是 list），`esc()` 拿到非字符串 → 整页只剩「[异步出错] (s || "").replace is not a function」，而 `verify-card`（E042 只查行长度 4）与 curl 都过。
- `{{` 残留 = 0；照片/字形 `<img>` 全 200；族卡页有「釋義」「聲母擬態」两栏；简体/异体路由 200。
- 服务启动（必须后台 job，`Start-Process` 会被回收）：

```powershell
$env:PORT='8099'; & 'C:\Users\萧磊\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe' web\server.mjs
```

### 8.6 改坏了怎么回滚

- 单文件恢复：`git show HEAD:web/public/cards/兩.json > tmp && mv tmp web/public/cards/兩.json`（或 `git restore --source=HEAD -- <path>`）。
- 新文件写坏：直接删（未 `git add` 前不进库）。
- 大 JSON 被 pretty-print 污染：从 `git show HEAD:<path>` 取原格式，用 Python 在原对象上改，再按原 `separators` 写回；参考 captions.json 事故（§12）。
- 不要 `git checkout -- .`、不要 `git clean -fd`（会连别人的改动一起清）。

## 9. 并行产线：拆单、派工、合并

适用：建整部（>15 行族表）、补多张族卡。单卡不要拆。

### 9.1 三条铁律（2026-11-22 308/309 撞车后定）

1. **共享文件单写者**：`cards/index.json`、`alias-index.json`、`cards/variants.json`（源）、`web/public/variants.json`（生成）、`glyphs/index.json`、`photos/*`、父卡、服务、git —— 只有 lead 写，且只在合并完成后写一次。worker 一律不碰。
2. **工人只写两处**：`<cards-dir>/<字>.json` 和 `<results>/batch-NN.json`。别人批、共享文件、父卡都不碰。
3. **一部一 lead，开工先上锁**：`workplan.py lock`。两个 lead 同时各自重建索引，就是 308/309 互相回退的直接原因。
4. **只在本 repo 的当前工作树内工作**：同一台机器可能有别的 checkout/生产目录；不要读它们找答案，也不要读 git 历史/远程/对象库找旧桥句。

### 9.2 所有权矩阵

| 产物 | 谁写 | 时机 |
|---|---|---|
| `cards/<族字>.json` | 各 worker（一人一批） | 派工期间 |
| `results/batch-NN.json` | 各 worker | 派工期间 |
| 父卡 `zizu.groups[].rows[3]` | lead | merge |
| `cards/variants.json`（源） | lead | 备料/集成 |
| `web/public/variants.json` | `build-card-index.py` 生成 | 集成（不手改） |
| `cards/index.json`、`alias-index.json` | `build-card-index.py` | 集成 |
| `glyphs/**`、`photos/**` | lead | 派工前备料；集成时补 |
| 服务重启、git、memory | lead | 集成/提交 |

### 9.3 开工前 30 秒

```powershell
tools\git.cmd status --short
.runtime\python\python.exe tools\workplan.py status
.runtime\python\python.exe tools\workplan.py lock --owner <你的名字> --bu <部名>
```

- `status` 显示别人的 lock（12 小时内）→ **停**：换部、或只做只读备料，不要集成；确需接管才 `--force`，并先问主人。
- `git status` 有别人改的共享文件（index/variants/glyphs/index/photos）→ 视为脏：**不重建、不覆盖、不提交这些路径**；先把你的卡做成独立 commit，再协调。
- HEAD 在你干活期间前移 → 提交前重读要改的文件；不要拿开工时的快照写回。

### 9.4 阶段

0. **上锁**（§9.3）。
1. **lead 备料**：判型（§1）、取原文（§2）、抽字形/照片/參證并核数（§3）、补 `cards/variants.json`（§7）。
2. **lead 写 manifest**：族表拆组与行，行带 `quote`（引文到首句）、`shiyi`（原稿整行去字头+拼音）、`cls`、`pinyin`，桥句留空；特殊行标 `kind`（`translit`/`ezi`）与 `notes`（多音取读、声母取项提示）。
3. **lead split**：`workplan.py split` 生成批次、结果模板、README。
4. **worker 并行**：按 §9.6 契书写卡 + 桥句 + 自检。
5. **lead 收单**：`workplan.py check --cards-dir`（覆盖、桥句、釋義逐字一致）；`workplan.py audit` 查有没有人越界写了共享文件。
6. **lead merge**：先 dry-run 再 `--apply`，只写父卡。
7. **lead 集成**：`build-card-index.py` 一次重建 index/alias/root-variants；重启服务。
8. **集成门**：`verify-card --bu`、`check-bu`、`check-ezi`、`check-cardhygiene`、`check-shiyi`、`check-luodian`、页检（§8、§10）。
9. **按路径提交**（§11）；`workplan.py unlock`。
- **单 agent 建族字**：自己就是 lead；父卡行按 §4.3/§5 自己补，不要求 `workplan.py split/merge`；其余（verify、索引、提交）照 §8/§11。

### 9.5 manifest 与命令

```json
{
 "bu": {"num": 309, "name": "面", "head": "面"},
 "volume": {"ch": "卷五十四网", "label": "卷五十四网"},
 "groups": [
  {"title": "①指眼瞼的閉合，表示沉迷、羞愧、勉力", "parent": "面",
   "rows": [
    {"order": 1, "label": "湎（䤄𨟺𩈳）", "char": "湎", "pinyin": "miǎn",
     "cls": "水", "quote": "《說文》「…」", "bridge": "",
     "shiyi": "《說文》：…（原稿整行去掉字头+拼音）", "kind": "normal", "notes": ""}
   ]}
 ]
}
```

```powershell
$env:PYTHONIOENCODING='utf-8'
# 拆：每批 5–6 行；--cards-dir 指定工人写卡目录（生产=web/public/cards，试点=.tmp-pilot/cards）
.runtime\python\python.exe tools\workplan.py split --manifest .tmp-plan\309.json --batch 6 --out .tmp-plan\309 --cards-dir web\public\cards
# 收单：桥句、覆盖、族卡釋義逐字（不写盘）
.runtime\python\python.exe tools\workplan.py check --manifest .tmp-plan\309.json --results .tmp-plan\309\results --cards-dir web\public\cards
# 越界审计：只该有本批卡与结果；共享文件被改会打 OUTSIDE
.runtime\python\python.exe tools\workplan.py audit --manifest .tmp-plan\309.json --results .tmp-plan\309\results --cards-dir web\public\cards
# 合并（先 dry-run，确认后再 --apply）
.runtime\python\python.exe tools\workplan.py merge --manifest .tmp-plan\309.json --results .tmp-plan\309\results --cards-dir web\public\cards --apply
```

- `merge` 用 `[label,pinyin,cls,quote+"——"+bridge]` 重建行，按 `(group,order,char)` 覆盖父卡；有错（缺行、重复、空桥、桥句违规）exit 1 且不写盘。
- `bridge` 以「——」开头、或 `text` 整行给出（音译/名物/讹字）时原样用。
- `kind=translit` 写 `音譯字，只取其音`；`kind=ezi` 用 `text`，无「——」。

### 9.6 worker 契书（派工时原样给）

> 你只做本批 `batch-NN.json` 里的行。
> 1. 先读 `.dsh/skills/hanzi-card/SKILL.md` 的 §4/§5/§6 与 `README.md`。
> 2. 每行一张 `<cards-dir>/<字>.json`：`char/head/pinyin/bus/level:3/parent` 按工单；`shiyi` **逐字**等于工单 `shiyi`；`shengmu` 按 §6 自拟；`aliases` 只列 head 括注里、且无独立卡的字；不加 zizu/zixing。
> 3. 桥句按 §5.2 自拟，填 `results/batch-NN.json`（`{group,order,char,bridge,evidence}`）。
> 4. 自检到 0 error：`verify-card.py --file <cards-dir>/<字>.json --cards-dir <cards-dir>`。
> 5. **只写自己批的卡与结果文件**；禁止改父卡、index、variants、glyphs、服务、git；不要动别人批。
> 6. 交付：RESULT 行、桥句原文、不确定点（工单缺什么、哪条规则最难）。

### 9.7 批次与并行度

- 默认 **5–6 行/批**；有 inline 形、多音、长释义时 3–4 行；纯名物短行可 8 行。
- 同时跑 3–6 个 worker 最稳；每多一个 worker，lead 的合并核对不省。
- 一个 worker 只拿一批；批次之间不共享文件，避免互相看见对方的桥句。

### 9.8 集成门（lead 不能省的手工复核）

- `workplan.py audit` 必须 0 越界；有 OUTSIDE 先查是谁改的，别直接提交。
- 抽 1–2 行**自己重读原稿**，核对 worker 的 `shiyi` 与桥句；机器只拦格式，不判「搭桥是否讲得通」。
- 桥句与声母是否互相复述：同一物象/同一组词出现两次就改。
- 重跑旧部时，父卡已有 gold 桥句会泄题：先把对应行桥句清空或换占位再发单。
- worker 报「不确定」的条目逐条裁决，裁决写进交付说明，不留在聊天里。

### 9.9 冲突处理

| 症状 | 处置 |
|---|---|
| lock 被别人持有 | 等/换部/只做只读准备；不集成、不重建索引 |
| git status 有别人改的 index/variants/glyphs-index/photos | 不碰这些路径；只提交自己的卡与图；请对方先提交，或等其提交后再重建 |
| 提交时 HEAD 已前移 | 重读目标文件；`git diff` 看新改动；只 add 自己路径 |
| 自己的索引条目被整体覆盖 | 不反复重写；在最新文件上只补自己的键，重建一次并立即提交 |
| 两人改了同一张卡 | 后手先读对方版本，人工合并语义；不整文件覆盖 |
| worker 写了父卡/index | `git restore` 该文件，重派该批；audit 会指出越界 |

**绝对禁止**：`git add -A`、`git checkout -- .`、`git clean -fd`、`git reset --hard`。

### 9.10 实测与事故

- 2026-11-22 试点：2 worker × 2 行（緉/輛、倆/𨨄）首轮 PASS；桥句 8 字内。
- 2026-11-22 308/309 并行：309 会话整体重写 `variants.json`/`glyphs/index.json`，把 308 刚加的 7 个简体键与 㒼 的索引条目回退，HEAD 前移两次；靠「按路径提交 + 在对方最新文件上重补」收场。§9.1 由此而来。

## 10. 验收清单（整部交付前逐条打勾）

```powershell
$env:PYTHONIOENCODING='utf-8'
.runtime\python\python.exe tools\make-charmap.py --bu 面 --expect .tmp-expect.json
.runtime\python\python.exe tools\verify-card.py --bu 面 --expect .tmp-expect.json --page --alias-pages --photo-strict   # PASS 0/0
.runtime\python\python.exe tools\check-bu.py 面            # 部 面: 成员 N，二级 M，问题 0
.runtime\python\python.exe tools\check-rows-cards.py --bu 面   # RESULT PASS · missing 0（含讹字行）
.runtime\python\python.exe tools\check-ezi.py              # bad 0
.runtime\python\python.exe tools\check-cardhygiene.py      # label 0 / dup-zizu 0
.runtime\python\python.exe tools\check-luodian.py 面       # rows N bad 0
.runtime\python\python.exe tools\check-shiyi.py            # checked N violations 0
.runtime\python\python.exe tools\build-card-index.py       # index N / alias M
.runtime\python\python.exe tools\card-audit.py check       # 审校指纹：改动/新增/已删 都应为 0；有则先报主人复核
.runtime\python\python.exe tools\check-section-source.py   # A 部头/二级整段取自别卷应为 0
.runtime\python\python.exe tools\audit-photos.py --doc "D:/字谱智能体/卷五十四  网.docx"   # 整卷：未落位 0
node tools/check-spa-render.mjs --buses 311-311   # 站内 SPA：checked N bad 0
```

- 页检：`/card/<部头>` 图注数 = 字形+參證+插图；`{{` 残留 0；简体/异体路由 200。
- **站内 SPA 渲染**：`node tools/check-spa-render.mjs --buses <部号段>` 必须 `bad 0`（它真跑 `cardBody`；族表行多包一层会让整页只报 `(s || "").replace is not a function`，而 verify/curl 都不拦）。
- 讹字行：`check-rows-cards` missing 0；每张讹字卡 `noRoot:true`、`ezi` 组题照录、父卡行无 `——`；卡页 200、无断图（行首字若是正字别名，页图可能借正字卡的，逐张点开看 200）。
- **插图四处齐**：卡 `photos`、`glyphs/index.json` 顶层 `photos`、`photos/index.json`、`photos/captions.json`；`verify-card --photo-strict` 的 E057 = 0。**整卷收尾**再跑一次 `tools/audit-photos.py`，确认原稿每个独立图片段都落位（2026-11-22 卷五十四就是逐部补图时漏了卷首两图）。
- 字形：`verify-card` 的 E056 = 0（没有现代字混进古文字形序列）；有则按 §3.6 归位。
- 越界：`workplan.py audit ... --allow "tools/*"` 为 0；`git status` 里只该有本次产物与 `tools/` 新工具；`.tmp-*` 临时文件删掉。
- `build-card-index.py` 输出 `index N / alias M / variants K` 三个数（root variants 由它同步，不手改）。
- 最后回主人：结论先行（建成/提交 hash/校验数字/图数），再讲异常与下一步。

## 11. 提交与记忆：分三层，别让单字牵动全局

### 11.1 三层记录

| 改动 | 该写 | 不要写 |
|---|---|---|
| 单字（补卡/改图/改桥句） | 卡 JSON、`glyphs/<字>/`、必要时 `cards/variants.json` | HANDOFF、CURRENT、exegesis、SKILL |
| 整部（部头+族+图+索引） | 上述 + index/alias/root-variants + CURRENT 一条 | HANDOFF 只在部完成/待办变时改 |
| 规则或流程变更 | exegesis（内容规则）或 SKILL（流程）二选一为源 | 另一处只放指针；HANDOFF 只留一行 |

- **单字建卡不写任何 memory 文档**；回主人一句话即可。只有发现「新错误类」才动 HANDOFF/SKILL。
- CURRENT 一部一条：部号、字数、校验数字、页检图数；不写过程。
- HANDOFF 只维护四行（Done when、最新提交、最近一部、待办）+ 错误类标题；细节在 SKILL §12。

### 11.2 单字最小提交面

1. `web/public/cards/<字>.json`
2. `web/public/glyphs/<字>/`（有新图时）
3. `web/public/cards/variants.json`（有简体时；root variants 由 `build-card-index.py` 生成，不手改）
4. `cards/index.json` / `alias-index.json`（动了别名/简体才要，且由脚本重建）

页检：`/card/<字>` 图数对、无 `{{`；`/card/<简体>` 200 或 302。
提交信息：`cards <字>：…`。

**审校指纹（2026-12-08 主人定：免得审定过的字又被改动变错）**：提交前跑 `tools\card-audit.py check`。输出的「改动/新增/已删」就是这批动过的卡；有就先把清单报给主人复核，通过后再 `stamp`（整批）或 `stamp --only 字,字` 盖章。没盖章就提交，等于把未复核的改动混进已审基线。

### 11.3 整部提交

- 只 `git add` 本次产物；**绝不 `git add -A`**。
- 不删 `debug.log`、`intake/bao/`；不 glob 删 `tools/_tmp_*`。
- 提交信息：`cards <部号> <部名>（<头字> N形/<二级> M形，K 族卡，插图 P；…）`。
- 工具改动单独 `tools: …`，不与 cards 混。
- 提交前 `workplan.py audit --manifest … --allow "tools/*"` 确认没有越界文件。

### 11.4 记忆模板

- HANDOFF 四行 + 待办一项（只写数字与下一部）。
- CURRENT 一条：`- 2026-MM-DD：<部> <字数>；check-bu 0/N、ezi 0、页检 N 图；<异常一句>`。

## 12. 事故库（都是踩过的）

| 症状 | 原因 | 处置 |
|---|---|---|
| 整份 diff 几千行 | 用 `json.dumps(indent=2)` 重写别人 `indent=1`/单行的 JSON | 先 `git show HEAD:<path>` 看格式，按原格式写；大 JSON 用 `separators=(",",":")` |
| 控制台中文乱码 | 控制台 GBK，不是文件坏 | 别据此改文件；用 Python 读 UTF-8 打印或写文件 |
| 照片 404 | 顶层 `photos` 写了 `01.jpg` | 写 `photos/<字>/01.jpg` |
| 页面图数不对 | 图按内容/最近字头归属 | 只按「▲」图注段落区间归属 |
| 图片重复 | 批量抽图把同一张分给两字 | 比 sha256，删错主的那份并清两处 index |
| 页面有图、站内点开没图（或反过来） | 只写了 `glyphs/index.json` 两处 photos，没写 SPA 的 `photos/index.json` / `photos/captions.json` | 插图要写四处（§3.4）；`verify-card --photo-strict` 的 E057 拦 |
| 整卷少图、逐部却都对 | 只管部内字头区间，漏了卷首独立图片段（无字头） | 卷首图挂该卷卷卡（§3.3，不挂部头卡）；整卷跑 `tools/audit-photos.py` |
| 图注是编的 | 没 ▲ 也写了「山脊（日落時分）」这类描述 | 图注只能照录 ▲ 后文字，没有就 `""`（§3.3） |
| 落点啰嗦 | 把「搭桥」写成解释句，还带因果 | §5.2；`check-luodian` 严格模式 0 |
| 卡与 build 脚本不一致 | 建完又用补丁脚本改 JSON，脚本没同步 | **建成后 JSON 是唯一真源**；一次性 build 脚本头部加「已过期，勿运行」，或删掉 |
| 释义被改短 | 把引文摘句当释义 | 族卡釋義＝原稿整行；`check-shiyi` |
| 字形图少几张 | 抽取器静默跳过 EMF/WMF 或 >900KB | 抽完数 `files` 对数；转 PNG/调 `--maxbytes` 补抽 |
| 參證图并进本字 | 段落末尾 `N图X` 被当成本字字形 | 按 §3.2 分 `extra`/`cankao`，不要覆盖他字 files |
| 并行时桥句互相打架 | 两个 worker 写同一行/父卡 | 一人一批、父卡只由 lead merge；重派单批 |
| 共享文件被整体回退 | 两个 lead 各自重建 `variants`/`glyphs/index`，后写者用旧快照 | 一部一 lead、开工 lock、只在 merge 后重建一次；提交按路径（§9.1、§9.9） |
| 字形序列混入现代字 | 括号里的字体渲染简图被当古文字形 | E056 告警；按 §3.6 移到 `glyphs/chars/<hex>.png`，重编号并补别名 |
| 字形/插图带栏外字（「64期」「甲3510」）或半截长条 | 抽图没按 docx `a:srcRect`/VML crop 裁剪，直接存了母图 | 按 §3.1b 先裁再入库（EMF 先渲染）；照片同理，别拿未裁母图充数 |
| 桥只扣一头、自由延伸 | 桥只写声旁给出的抽象面、不写本字本義，或只写本字表面的动作/感官、不扣组题，或加原文没有的成分 | 按 §5.2 六问/两头重写；必须同时扣本组概括义项＋本字本義；每个成分有原文根据 |
| 讹字组只录行、不建卡 | 旧技能 §1.3 写「讹字/形近字行不建新卡」；2026-11-22 主人改令：形近讹字也要建卡 | 按 §4.3 补讹字卡（`noRoot:true`＋`ezi`）；父卡行保持整行无 `——`；`check-rows-cards` 逐行拦 |
| 单字建卡改了一堆文档 | 把「记录」当成每字必做 | 三层记录（§11.1）：单字不写 HANDOFF/CURRENT/exegesis/SKILL |
| 简体表两份改漏一份 | 手改 root 与 cards 两份 | 只改 `cards/variants.json`；root 由 `build-card-index.py` 生成 |
| 改完字形，页面上还是旧的（本机/域名皆然） | 两层缓存：SPA 的 `glyphs/index.json` 无版本号，浏览器按 `max-age` 缓存 1h；Cloudflare 的「/glyphs/ 长缓存」规则再把它钉 4h（实测 age 3h 仍是旧数据）。重编号后图还会同名不同内容，被浏览器/边缘缓存 24h | 已改成索引与每张字形图都带 `?v=__GLYPH_V__`，`__GLYPH_V__` 由 `server.mjs` 按索引 mtime 注入（图一换 URL 就换，不必清缓存）；JSON 另走 ETag/304。改完 `server.mjs` 写 `web/data/restart.request`，守护任务一分钟内重启生效（`keepalive.ps1`）。仍看到旧页就强刷一次 |

## 13. 一句话

**原稿照抄，图按段归，桥两头扣（本组概括义项＋本字本義），一句十二字以内；名物有物性也搭桥；讹字也建卡（`noRoot`＋`ezi`）；单字只动卡与图，整部走「lock → manifest → split → 并行 → check → merge → 集成门」，全绿再按路径提交。**
