# 摩洛哥旅行手册 · 共享仓库 AI 协作与发布指引

本仓库托管 2027 冬季摩洛哥自驾公开旅行手册（线上站点：[maroc.cwan.fr](https://maroc.cwan.fr/)），面向任意 AI Agent 工具保持中立与完全自包含（仓库内代码与文档严禁引用上层目录的任何文件）。

## 1. 数据与界面分离（零前端构建）
- **唯一事实来源（SSOT）**：全部路线、地点、大交通路段与行前指南统一维护在 `./data/*.json`，详细规范见 [SCHEMA.md](SCHEMA.md)（`v2.0.0`）。
- **静态展示页（结构、引擎与主题分离）**：`index.html`、`base.css`、`app.js` 保持目的地无关的通用三级浏览结构、基础布局与渲染逻辑（运行时动态 `fetch('./data/...')`，禁止硬编码行程正文、标题或图片路径）；目的地专属配色、板块标签、字体与装饰样式独立放在 `theme.css` 中，以便后续旅行项目直接复用前三者。
- **校验与导出**：修改 `./data/` 下任意 JSON 后，必须运行 `python3 tools.py validate` 并确保 0 Error；导出同步表格或地图图层分别运行 `python3 tools.py export-sheet` 与 `python3 tools.py export-kml`（产物落入 `.gitignore` 忽略的 `exports/`）。
- **参考归档**：`./reference/` 为早期初稿归档，仅作查阅，不参与当前校验。

## 2. 数据编辑铁律
1. **严格脱敏（公开仓库）**：页面、JSON、代码、图片元数据与提交记录均严禁包含个人真实姓名、出发城市与具体航班号、实付私密价格、酒店确认号、护照信息或聊天原文。
2. **字段归属与零冗余**：
   - `places.json` 只放客观通用地理/场馆信息（分 `cluster` 与四类 `poi`），严禁写入主观 `suggested_stay`。
   - `legs.json` 只放可复用的跨城/枢纽大交通；市内小交通写在具体小节点的 `transit_from_prev` 中。
   - 行程小节点 `activities[]` 必须引用 `places.json` 中已存在的真实 `poi`（`place_ref` 必填，严禁 `null` 假占位），名称与 `category` 直接从 `places.json` 继承，不重复填写；仅需区分特定动作时填写可选 `action`。
   - 每日住宿以当天末尾的 `lodging` 小节点表达，禁止使用冗余 `overnight_place`。
3. **数据纯净**：JSON 中只放纯事实与编排数据，严禁夹带给后续 Agent 的待办指令或“待细化/待选”占位；尚未细化具体 POI 的大节点保持 `activities: []` 并将路线标为 `status: "outline"`。
4. **禁止编造地理与时效信息**：新增地点和路段须标注 `verified_source`；无法核实的经纬度、开放时间或票价保持 `null` 或标注 `unverified`。编辑前先查 `places.json` 与 `legs.json` 复用已有数据。

## 3. 网站版本与发布规则
1. 仅修改 `AGENTS.md`、`README.md`、`SCHEMA.md`、`tools.py` 等文档或工具时，保持网页版本不变。
2. 发布网站内容（`data/*.json`）、图片、样式或交互改动时，读取 `index.html` 页眉中唯一的 `#version`，保留 `v主版本.次版本.修订号` 格式，仅将修订号加一（同一批发布无论包含多少改动只递增一次）。
3. 发布前核对页眉版本及变更清单，**保留 `CNAME`（`maroc.cwan.fr`）**，并确认 `python3 tools.py validate` 通过。
4. 推送后确认远端 `main` 包含本次提交，等待 GitHub Pages 部署完成，在 [maroc.cwan.fr](https://maroc.cwan.fr/) 核对页眉版本、三级浏览切换、大交通里程/耗时与资源加载。
5. 交付时附提交或文件链接，说明核验结果、待复查项及重要假设。
