# Data Schema & Contract (`v2.0.0`)

本文件定义本仓库 **数据层（`data/*.json`）与展示层（`index.html`）的统一数据协议**。核心原则为**严格区分客观地理资产与主观行程编排**、**零重复冗余字段**、**严禁在数据中塞入未核实假占位或给 Agent 的指令性文本**。

---

## 1. 三级浏览模型

```text
Level 1 · 行程级别（manifest.json → itineraries/<route-id>.json）
  └─ 切换主方案 A / 备选线 B / 其他方案 C...

Level 2 · 行程概览（days[].blocks[]）
  └─ 每日由「大节点 cluster」与「大交通 leg」交替组成，展示方向与跨城里程/耗时
  └─ 每日住宿不冗余写在 day 字段，前端直接按 places[place_ref].category == "lodging" 提取

Level 3 · 节点明细（cluster block 展开后的 activities[]）
  └─ 每一项必须引用 places.json 中真实存在的原子地点（kind == "poi"）
  └─ POI 严格归类为 4 种：
       • sight   游览
       • dining  用餐
       • lodging 住宿（置于当日最后一个 cluster 末尾；支持同城换宿或离境日无住宿）
       • hub     交通站点（机场、租车门店、车站、码头）
  └─ 市内点到点小交通直接在相邻真实小节点上用 transit_from_prev 标注
```

---

## 2. 字段归属边界（客观共享 vs. 行程专属）

| 数据归属 | 文件 | 包含字段 | 严禁放入 |
|---|---|---|---|
| **客观地点资产**（跨行程通用） | `data/places.json` | `kind` (`cluster`/`poi`)、`name_zh`/`name_en`、`google_place_id`、坐标、`summary`、`highlights`、`photo_score`、`seasonal_notes`、`parking_tip`；POI 含 `category`、`parent_cluster`、可选 `description`（背景导览）与 `visit_highlights`（必看细节/机位清单）、客观 `opening_hours`/`ticket_mad`/`booking_required`/`official_url` | 主观建议停留时长（如 `suggested_stay`）、某条路线的优先级或安排 |
| **客观大交通路网**（跨行程复用） | `data/legs.json` | 跨大节点/枢纽的 `from`/`to`/`via`、`mode`、`distance_km`、`duration_min`、`road_risk`、`road_note`、`maps_url` | 市内小交通、具体某天出发时刻 |
| **具体行程编排**（每条路线独立） | `data/itineraries/*.json` | 每日 `blocks[]`（大节点与大交通顺序）、每个大节点内引用的 `activities[]`（`place_ref`、可选 `action`、`time_window`、`duration_min`、`transit_from_prev`、`priority`、`note`） | 重复抄写 `places.json` 的名称或 `category`；`place_ref: null` 假占位；给后续 Agent 的待办指令 |
| **脱敏行前通用手册** | `data/guide.json` | 通用证件、租车核查项、官方路况/预警链接、应急电话、撤退触发条件 | 个人隐私与预订凭证 |

---

## 3. 各文件字段规范

### 3.1 `data/manifest.json`
- `schema_version`: `"2.0.0"`
- `trip`: `{ title, date_start, date_end, ground_nights, gateway, timezone, ramadan_estimated_start, updated_at }`
- `default_route_id`: 默认路线 `id`
- `routes[]`: `[{ id, code, role ("primary"|"fallback"|"variant"), name, badge, summary, trigger_condition, file }]`
- `data_files`: `{ places, legs, guide }`

### 3.2 `data/places.json`
顶层键为 `places`（字典对象，Key 为小写下划线 ID）。

#### A. 大节点（`kind: "cluster"` — 城市 / 区域 / 景区片区）
| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `kind` | `"cluster"` | 是 | 行程概览级大节点（无直接执行意义，提供方向、风貌简介与 POI 归属） |
| `name_zh` / `name_en` | string | 是 | 中英文名称 |
| `region` | string | 是 | 板块归属（如 `atlantic \| north \| imperial \| sahara \| south`） |
| `google_place_id` | string \| null | 是 | Google Maps 核验 ID；未核验为 `null` |
| `lat` / `lng` | number \| null | 是 | WGS84 坐标；未核验保持 `null`，禁止编造 |
| `verified_source` | string | 是 | 核验来源（如 `"google-maps-mcp"` 或 `"unverified"`） |
| `photo_score` | int (0–5) | 是 | 客观景观/摄影辨识度评分 |
| `summary` | string | 是 | 一句话风貌定位，便于临时取舍参考 |
| `highlights` | string[] | 是 | 客观核心看点数组（2–4 条） |
| `seasonal_notes` | object | 是 | `{ winter: string, ramadan: string }` |
| `parking_tip` | string | 否 | 该片区通用停车规律 |
| `photo` | string \| null | 否 | 相对路径（如 `"photos/B.jpg"`） |

#### B. 原子小节点（`kind: "poi"` — 可直接执行的单点）
| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `kind` | `"poi"` | 是 | 可执行原子地点 |
| `category` | enum | 是 | 严格四选一：`"sight" \| "dining" \| "lodging" \| "hub"` |
| `parent_cluster` | string | 是 | 所属大节点 ID（必须指向 `places.json` 中的 `cluster`） |
| `name_zh` / `name_en` | string | 是 | 中英文名称（行程活动直接继承此名称，不重复填写） |
| `google_place_id` | string \| null | 是 | Google Maps 核验 ID |
| `lat` / `lng` | number \| null | 是 | WGS84 坐标；未核验为 `null` |
| `verified_source` | string | 是 | 核验来源 |
| `summary` | string | 是 | 一句话速览定位（卡片列表展示用） |
| `description` | string \| null | 否 | 较完整的背景/建筑/历史导览说明（尤适用于 `sight` 节点，避免现场临时查资料） |
| `visit_highlights` | string[] | 否 | 现场必看细节、关键展品或摄影机位清单（尤适用于 `sight` 节点，避免错过重要看点） |
| `opening_hours` | string \| null | 否 | 客观常规开放时段（未核实为 `null`） |
| `ticket_mad` | number \| null | 否 | 客观成人单次参考票价（免费填 `0`，不适用/未核实为 `null`） |
| `booking_required` | boolean | 否 | 客观是否需提前预约 |
| `official_url` | string \| null | 否 | 官网或购票链接 |
| `tips` | string | 否 | 客观实用贴士 |
| `photo` | string \| null | 否 | 相对路径 |

### 3.3 `data/legs.json`
顶层键为 `legs`（字典对象，Key 建议 `<from>__<to>`）。仅存放**跨大节点/枢纽的大交通**：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `from` / `to` | string | 是 | 必须引用 `places.json` 中 `kind == "cluster"` 或 `category == "hub"` 的 ID |
| `via` | string[] | 是 | 途经节点 ID 数组（可为 `[]`） |
| `mode` | enum | 是 | `"drive" \| "train" \| "bus" \| "ferry" \| "flight"` |
| `distance_km` | number | 是 | 里程（公里） |
| `duration_min` | integer | 是 | 净移动耗时（分钟，不含停留与堵车） |
| `road_risk` | enum | 是 | `"low" \| "medium" \| "high_winter"` |
| `road_note` | string | 是 | 客观道路特征与风险说明 |
| `maps_url` | string \| null | 否 | 导航链接 |
| `verified_source` | string | 是 | 核验来源与日期 |

### 3.4 `data/itineraries/<route-id>.json`
每个文件代表一条路线方案，顶层字段含：`schema_version`, `id`, `code`, `name`, `status` (`"outline" | "ready"`), `days[]`。

- **路线阶段语义**：
  - `status: "outline"`：已完成 Level 2 大节点（`cluster`）与大交通（`leg`）编排；尚未选定具体 POI 的 `cluster` 其 `activities` 保持空数组 `[]`。
  - `status: "ready"`：已完成 Level 3 细化；每个 `cluster` 均包含真实 `poi` 活动。
- **单日对象 `days[i]`**：`day` (int, 1-based), `date` (`YYYY-MM-DD`), `weekday`, `title`, `ramadan` (bool), `blocks[]`（**不含 `overnight_place`**）。
- **`blocks[]` 两种块类型**：
  1. **大交通块 (`type: "leg"`)**：`leg_ref` (必填), `time_window` (可选), `buffer_min` (可选), `note` (可选)。
  2. **大节点块 (`type: "cluster"`)**：`cluster_ref` (必填), `activities[]`。
- **`activities[]` 原子活动字段**：
  - `place_ref` (string, **必填，严禁 `null`**)：必须指向 `places.json` 中已存在的 `poi`。名称与 `category` 直接从 `places.json` 读取，不在活动中重复抄写。
  - `action` (string, **可选**)：仅当同一地点在不同场景需区分具体动作时填写（如 `cmn_airport` 的 `"抵达提车"` vs `"还车离境"`，或同一沙丘的 `"日落"` vs `"日出"`）；无须区分时省略。
  - `time_window` (string, 可选)：`"HH:MM-HH:MM"`。
  - `duration_min` (int, 可选)：本行程计划停留分钟数。
  - `transit_from_prev` (string \| null, 可选)：从上一个真实小节点前往该点的市内小交通简述（如 `"步行 10 分钟"`、`"公交直达"`、`"驾车 10 分钟"`）；首节点或大交通直达后为 `null`。
  - `priority` (enum, 必填)：`"must" | "optional" | "backup"`。
  - `note` (string, 可选)：该行程专属实操备注。

#### 纯净示例（已细化的单日 `blocks[]` 片段）
```json
{
  "day": 2,
  "date": "2027-01-31",
  "weekday": "周日",
  "title": "卡萨布兰卡 → 拉巴特 → 舍夫沙万",
  "ramadan": false,
  "blocks": [
    {
      "type": "cluster",
      "cluster_ref": "casablanca",
      "activities": [
        {
          "place_ref": "hassan_ii_mosque",
          "action": "09:00 场次入内导览",
          "time_window": "09:00-10:15",
          "duration_min": 75,
          "transit_from_prev": "小出租 15 分钟",
          "priority": "must"
        }
      ]
    },
    {
      "type": "leg",
      "leg_ref": "casablanca__rabat",
      "time_window": "10:30-11:45",
      "buffer_min": 15
    },
    {
      "type": "cluster",
      "cluster_ref": "rabat",
      "activities": [
        {
          "place_ref": "kasbah_des_oudayas",
          "time_window": "11:55-13:00",
          "duration_min": 65,
          "transit_from_prev": "老城外车库步行 10 分钟",
          "priority": "optional"
        }
      ]
    }
  ]
}
```
（注：示例中的 `hassan_ii_mosque`、`kasbah_des_oudayas` 须先作为真实 `poi` 录入 `places.json` 后方可引用。）
