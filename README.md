# Maroc · 2027 冬季自驾旅行手册

公开静态交互路书仓库（发布至 [maroc.cwan.fr](https://maroc.cwan.fr/)），采用 **数据（`data/*.json`）与展示（`index.html`）完全分离** 的零前端构建架构，完全自包含，便于同行者在不同 AI Agent 环境中协同维护。

## 仓库结构

- `data/`：唯一事实来源（SSOT），遵循 [SCHEMA.md](SCHEMA.md) `v2.0.0` 协议
  - `manifest.json`：行程总览与多路线索引
  - `places.json`：客观地点主库（大节点 `cluster` + 四类原子小节点 `poi`）
  - `legs.json`：跨城/枢纽大交通线段主库
  - `guide.json`：脱敏行前准备、官方路况/预警入口与应急电话
  - `itineraries/*.json`：多路线实例（三级模型：路线 → 每日大节点/大交通 → 小节点活动）
- `tools.py`：零外部依赖 Python 3 校验与导出脚本
- `index.html` / `base.css` / `app.js`：目的地无关的静态交互骨架、通用布局与运行时渲染引擎（读取 `./data/*.json`，无需编译构建）
- `theme.css`：摩洛哥冬季专属视觉主题（色板、板块色带、排印与装饰纹样）
- `photos/`：带署名与 CC 许可的实景图（详见 [photos.md](photos.md)）
- `comments/`：意见页，独立静态页，复用 `base.css` 与 `theme.css`：行程核查（`/comments/`）与界面设计（`/comments/ui/`）；同目录的 `comments.md` 是内容相同的 Markdown 版，修改时两份一起更新
- `reference/`：早期探索路线归档（只读参考）
- `SCHEMA.md` & `AGENTS.md`：数据协议与 AI 协作发布规范

## 常用命令（Python 3 标准库，无需安装依赖）

```bash
# 1. 校验 JSON 结构、引用完整性、日期星期、时间窗与脱敏规则
python3 tools.py validate

# 1b. 可选：附加本地自定义敏感词表（每行一条正则，文件放在仓库外部）
python3 tools.py validate --blocklist /path/to/blocklist.txt

# 2. 导出供表格单向同步用的 CSV（输出至 .gitignore 忽略的 exports/）
python3 tools.py export-sheet

# 3. 导出供 Google My Maps 使用的分层 KML（输出至 exports/，需先补齐真实经纬度）
python3 tools.py export-kml

# 4. 本地静态预览 index.html
python3 -m http.server 8000
```

## 隐私边界
本仓库为公开仓库，严禁提交个人姓名、具体航班号、实付票价、酒店订单号或私人凭证。
