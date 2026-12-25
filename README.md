# 威学题库系统（Go 重构版 · MCP 规范）

基于 Go 标准库构建的单二进制 MCP 题库服务与数据校验工具（零第三方依赖），内置嵌入式前端界面、强类型 MCP 16 大题型模型、REST API、安全媒体资源托管与数据完整性校验 CLI。

## 工程目录结构（Standard Go Project Layout）

```text
题库/
├── go.mod                          # Go 模块定义（weixue.com/tiku，纯标准库零外部依赖）
├── Makefile                        # 构建、测试、竞态检测、静态检查与校验命令
├── cmd/
│   └── tiku/
│       └── main.go                 # 精简 CLI 入口
├── internal/
│   ├── app/                        # CLI 子命令调度（serve / validate / stats / version）、优雅退出与浏览器拉起
│   ├── config/                     # 类型化运行时配置、环境变量覆盖与路径合法性校验
│   ├── domain/                     # 强类型领域模型（MCP 16 题型、分类索引、题目结构、多态 JSON 解析与领域错误）
│   ├── repository/                 # 线程安全文件系统仓库（sync.RWMutex 缓存 + 严格路径防穿越防符号链接逃逸）
│   ├── validator/                  # MCP Schema、题型选项/填空规则、分类映射与配图资产完整性校验引擎
│   ├── service/                    # 业务服务层（书目列表、多维筛选、统计汇总与审计编排）
│   └── server/                     # net/http 路由、中间件（Panic 恢复/RequestID/结构化 slog/安全响应头）、API 与媒体服务
├── web/
│   ├── embed.go                    # //go:embed 静态资源嵌入（单二进制部署）
│   └── static/                     # 嵌入式前端（HTML / CSS / JS / 徽标）
├── data/
│   └── taxonomy.json               # 标准 JSON 格式的 MCP 学科、章节与题目映射索引
├── MCP题库数据/                     # 符合 MCP 规范的结构化题库数据包（7 套书目，共 1,545 题与配图）
└── 文档/
    └── 题库平台MCP规范/             # weixue-question-bank MCP 平台官方规范文档
```

## 快速开始

### 1. 编译单二进制可执行文件

```powershell
go build -trimpath -ldflags="-s -w" -o tiku.exe ./cmd/tiku
```

直接双击 `tiku.exe`（默认等效于 `tiku serve -open`），即可启动本地服务并自动打开浏览器预览题库。

### 2. CLI 子命令

```powershell
# 启动本地服务（默认监听 127.0.0.1:8788）
.\tiku.exe serve -host 127.0.0.1 -port 8788 -open

# 全量校验 7 套书目、1,545 题 MCP Schema、分类映射及全部配图文件
.\tiku.exe validate
.\tiku.exe validate -json

# 查看全库题型分布与书目统计
.\tiku.exe stats
.\tiku.exe stats -json

# 查看版本信息
.\tiku.exe version
```

### 3. REST API 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/v1/health` | 服务健康检查与书目总数 |
| `GET` | `/api/v1/question-types` | 返回 16 种 MCP 权威题型定义 |
| `GET` | `/api/v1/taxonomy` | 返回学科、章节树、题目映射及书目清单 |
| `GET` | `/api/v1/books` | 获取书目列表（支持 `?subject_id=`） |
| `GET` | `/api/v1/books/{id}/questions` | 获取指定书目题目（支持 `?subject_id=&group_id=&type=` 筛选） |
| `GET` | `/api/v1/stats` | 全库实时统计汇总 |
| `GET` | `/api/v1/validate` | 触发全库 MCP 数据完整性校验并返回详细报告 |
| `GET` | `/MCP题库数据/{path}` | 受路径穿越防护与白名单扩展名保护的只读题目配图/音频资源接口 |

## 质量保障命令

```powershell
gofmt -s -w .
go vet ./...
go test -v -cover ./...
go build -trimpath -ldflags="-s -w" -o tiku.exe ./cmd/tiku
```
