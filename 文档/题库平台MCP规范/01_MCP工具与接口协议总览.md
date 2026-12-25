# 01. 威学题库 MCP 工具与接口协议总览

- **MCP 服务端**：`weixue-question-bank`（版本 `0.2.0`）
- **接入协议**：JSON-RPC 2.0 over Streamable HTTP（`https://api.wisharedu.com/buddy/mcp`）
- **鉴权请求头**：`X-Question-Bank-Tiku-Token`（题库主鉴权）+ `X-Weixue-Editor-Token`（富文本/编辑器鉴权）
- **能力范围**：共提供 **65** 个 MCP 工具与 **78** 条底层 HTTP 路由。

## 一、MCP 工具分类目录（共 65 个）

### 基础查询与题目校验

| 工具名 | 必填参数 | 说明 |
|---|---|---|
| `subject_list` | `无` | List subjects available to this question bank. Select an ID before searching or creating questions. |
| `subject_admin_list` | `无` | Read the complete upstream subject tree and configuration fields. |
| `subject_create` | `name, code, parent_id, sort, mark, idempotencyKey` | Create a subject. Set parent_id to 0 at the root. |
| `question_type_list` | `无` | List deployed question types and whether each type can be created with the current authorization. |
| `question_type_admin_list` | `无` | List full question type configurations with optional keyword and comma-separated tag option IDs. |
| `question_type_tag_group_list` | `无` | List tag groups and options available to question types. |
| `question_search` | `subjectId` | Search source questions in one subject. Returns paginated summaries without answers. |
| `question_get` | `questionId` | Read a source question. The default summary returns metadata. Use answering for single-choice text and options or short-answer text and subquestions. Use edit with edit permission to include answers. |
| `question_edit_get` | `questionId` | 读取独立单选、多选或简答题的编辑详情，返回 revision、业务标题、小题 ID、选项 ID 和现有答案。 |
| `question_validate` | `question` | Check the selected subjects, choices and correct choice of a single-choice draft before saving. |
| `question_dedup_check` | `items` | 按小题文本查询题库重复项。最多 100 个条目，每个条目使用唯一 client_key 对应查重结果。 |
| `question_similarity_get` | `questionId` | 读取当前源题的可见相似题成员。返回关联题 ID、题型 ID 和不含答案的摘要。 |
| `operation_get` | `operationId` | Read the outcome of a question-bank write by its operation ID. |
| `portable_text_convert` | `text` | Convert text, line breaks, and LaTeX delimited by $...$, $$...$$, \(...\), or \[...\] to Weixue Portable Text JSON. Requires the editor connection token. |
| `question_asset_upload_image` | `mimeType, data, idempotencyKey` | Upload one image to the question bank editor's OSS directory. Supply raw base64 and the MIME type. Returns the public URL and object key. |

### 题目创建、编辑与批量导入

| 工具名 | 必填参数 | 说明 |
|---|---|---|
| `question_create` | `idempotencyKey, question` | Create one single-choice source question. LaTeX in stems or options requires the editor connection token. Keep the same request key when checking or retrying the same submission. |
| `question_create_authored` | `title, subjectIds, question, idempotencyKey` | 新建单选、多选、简答、填空、写作、口语、阅读、听力及对应题组。题干、选项和解析可用 $...$ 表示行内 LaTeX，用 $$...$$ 表示独立公式。可用 images 上传 PNG、JPEG、WebP 或 GIF 的 Base64 数据，按顺序嵌入题干或公共材料。正确选项从 1 开始。需要编辑器转换凭据。 |
| `question_update_text` | `questionId, expectedRevision, idempotencyKey` | 使用 question_edit_get 返回的 revision，修改独立单选、多选或简答题的业务标题、现有小题题干、选项、答案或解析。修改公式使用 $...$ 或 $$...$$，保留题目、选项及附件 ID。 |
| `question_import_submit` | `list, idempotencyKey` | 异步批量导入已审核的题库保存体。按 list 顺序回配结果。content、analysis 和 *_json 必须是已转换的 Portable Text，type_id 从当前题型目录获取。受理后用 question_import_status 查询 task_id。 |
| `question_import_status` | `task_id` | 按 task_id 查询异步导入进度和成功、失败明细。明细 index 对应提交时从零开始的数组位置。 |

### 章节与知识图谱版本管理

| 工具名 | 必填参数 | 说明 |
|---|---|---|
| `chapter_version_list` | `subject_id` | List chapter versions for a subject. |
| `chapter_version_create` | `subject_id, name, idempotencyKey` | Create a chapter version for a subject. |
| `chapter_list` | `subject_id, chapter_version_id` | List chapters as a tree in a subject and chapter version. |
| `chapter_create` | `name, parent_id, mark, subject_id, subject_chapter_version_id, idempotencyKey` | Create a chapter. For before or after placement, include target_id. |
| `chapter_import_tree` | `subject_id, subject_chapter_version_id, tree, idempotencyKey` | Import a nested chapter tree with at most 1000 total nodes. Use parent ID 0 for the root. |
| `knowledge_version_list` | `subject_id` | List knowledge outline versions by subject. Enable filter uses 1 for enabled and 0 for disabled. |
| `knowledge_version_create` | `subject_id, name, idempotencyKey` | Create a knowledge outline version with optional existing root point IDs. |
| `knowledge_point_list` | `subject_id` | List a subject's knowledge tree. Optionally supply one version ID or a comma-separated list of version IDs. |
| `knowledge_point_create` | `name, parent_id, mark, subject_id, knowledge_version_id, idempotencyKey` | Create a knowledge point. For before or after placement, include target_id. |
| `knowledge_point_import_tree` | `subject_id, knowledge_version_id, target_parent_id, tree, idempotencyKey` | Import a nested knowledge tree into a version. Specify append to place it after existing siblings. |
| `knowledge_point_relations_get` | `id` | Read prerequisite and downstream relationships for a knowledge point. |
| `knowledge_point_statistics_get` | `id` | Read the question and other usage statistics of a knowledge point. |

### 标签体系管理

| 工具名 | 必填参数 | 说明 |
|---|---|---|
| `tag_category_list` | `无` | List question tag categories. |
| `tag_category_save` | `name, status, sort, idempotencyKey` | Create a tag category. Status 0 is enabled, 1 is disabled. |
| `tag_group_list` | `无` | List question tag groups across categories. |
| `tag_group_save` | `category_id, name, code, subject_id, status, allow_render_package, choose_type, idempotencyKey` | Create a tag group. Status 0 is enabled, 1 is disabled. Choose type 1 is single select, 2 is multiple select. |
| `tag_node_list` | `group_id` | List tag nodes within a question tag group. |
| `tag_node_save` | `group_id, name, parent_id, mark, idempotencyKey` | Create a tag node. Set parent_id to 0 at the root; status 0 is enabled, 1 is disabled. |

### 试卷、练习、测评与资料纸质卷

| 工具名 | 必填参数 | 说明 |
|---|---|---|
| `paper_list` | `kind` | List exam, practice, assessment, adaptive assessment, or document papers. Status values are 0 draft, 1 published, and 2 offline when supported. |
| `paper_get` | `kind, paperId` | Read an exam paper's status and ordered source-question IDs. |
| `paper_admin_get` | `kind, paperId` | Read the full existing paper configuration. Use paper_get for an exam summary. |
| `paper_create_draft` | `kind, title, subjectId, questionIds, idempotencyKey` | Save a linear mock exam draft from existing single-choice questions in one subject. This draft is not published. |
| `paper_reference_check` | `kind, paperId` | Check practice-page and camp references to an exam, practice, assessment, or adaptive assessment. |
| `paper_copy` | `kind, paperId, idempotencyKey` | Copy an exam, assessment, or adaptive assessment to a new draft. |
| `exam_paper_save` | `paper_base, modules, idempotencyKey` | Create or edit an exam with modules, stages, questions and timing. For edits, set paper_base.id and keep existing module, stage and question references. |
| `practice_paper_create` | `title, subject_ids, description, answer_modes, result_page_type, exercises, idempotencyKey` | Create a draft practice paper with ordered questions and answer modes. |
| `practice_paper_update` | `id, title, subject_ids, description, answer_modes, result_page_type, exercises, idempotencyKey` | Edit a practice paper without changing its publication status. Read the current configuration and include all existing questions. |
| `assessment_paper_save` | `title, subject_ids, timed_mode, module_mode, modules, idempotencyKey` | Create or edit a standard assessment. Include the paper id and all existing module and question row IDs when editing. |
| `adaptive_assessment_paper_save` | `title, subject_ids, pool, idempotencyKey` | Create or edit an adaptive assessment. Include its id and all existing question pool row IDs when editing. The save mode follows the current status. |
| `document_paper_create` | `title, subject_ids, allow_share, allow_download, source_type, file, cover, idempotencyKey` | Create a document paper draft for a file already uploaded to the paper service. |
| `document_paper_update` | `id, title, subject_ids, allow_share, allow_download, source_type, file, cover, idempotencyKey` | Edit an existing draft or published document paper without changing its publication status. The current attachment is reused when its URL is unchanged. |
| `document_paper_batch_create` | `subject_ids, allow_share, allow_download, source_type, files, idempotencyKey` | Create document paper drafts from up to 20 already-uploaded files. |

### 自适应等级、引导页与前端配置

| 工具名 | 必填参数 | 说明 |
|---|---|---|
| `adaptive_level_template_list` | `无` | List adaptive assessment grade mapping templates. |
| `adaptive_level_template_save` | `name, metric, rules, idempotencyKey` | Create or edit an adaptive grade mapping template. Set id for edits. Metric 1 is scale score and 2 is accuracy. |
| `guide_page_list` | `无` | List exam introduction or closing templates with optional filters, where type 1 is introduction and 2 is closing. |
| `guide_page_get` | `code` | Read an exam introduction or closing template by its render code. |
| `practice_config_list` | `无` | List practice-page groups and their configurations. |
| `practice_config_get` | `id` | Read a practice page's full stored configuration, including component, node and mount IDs. |
| `practice_config_group_save` | `name, sort, idempotencyKey` | Create a practice-page group. |
| `practice_config_card_save` | `subject_id, name, mark, cover_url, sort, group_id, idempotencyKey` | Create a practice-page card. Group ID 0 refers to the default group. |
| `practice_config_query_original_covers` | `paper_document_ids` | Look up original cover image references for existing document papers. |
| `practice_config_button_template_list` | `无` | List practice-page button templates by name or default status. |
| `practice_config_button_template_save` | `name, idempotencyKey` | Create a practice-page button template. |

### 底层 REST API 透传调试

| 工具名 | 必填参数 | 说明 |
|---|---|---|
| `question_bank_api_list` | `无` | List the native admin API method/path pairs this connection can call. Use pathPrefix to filter routes by prefix. |
| `question_bank_api_request` | `method, path` | Call a listed admin API with your own native query and JSON body. Returns upstream HTTP status and response body in data. Writes require an idempotencyKey. |

## 二、底层题库 HTTP API 路由清单（共 78 条）

可通过 `question_bank_api_request` 工具按 `method` + `path` + `query/body` 调用（只读查询与管理接口齐全）：

| 方法 | 路径 | 网关 | 写操作 | 权限域 |
|---|---|---|---|---|
| `GET` | `admin/resource/subject/list` | `tiku` | 否 | `question-bank:read` |
| `POST` | `admin/resource/subject/store` | `tiku` | 是 | `question-bank:configure` |
| `POST` | `admin/resource/subject/update` | `tiku` | 是 | `question-bank:configure` |
| `GET` | `admin/resource/subject/get-version-list` | `tiku` | 否 | `question-bank:read` |
| `POST` | `admin/resource/subject/create-version` | `tiku` | 是 | `question-bank:configure` |
| `POST` | `admin/resource/subject/update-version` | `tiku` | 是 | `question-bank:configure` |
| `GET` | `admin/resource/chapter/list` | `tiku` | 否 | `question-bank:read` |
| `POST` | `admin/resource/chapter/store` | `tiku` | 是 | `question-bank:configure` |
| `POST` | `admin/resource/chapter/update` | `tiku` | 是 | `question-bank:configure` |
| `POST` | `admin/resource/chapter/batch-store` | `tiku` | 是 | `question-bank:import` |
| `GET` | `admin/resource/knowledge-version/get-version-list` | `tiku` | 否 | `question-bank:read` |
| `POST` | `admin/resource/knowledge-version/save-version` | `tiku` | 是 | `question-bank:configure` |
| `POST` | `admin/resource/knowledge-version/update-version` | `tiku` | 是 | `question-bank:configure` |
| `GET` | `admin/resource/knowledge-points/list` | `tiku` | 否 | `question-bank:read` |
| `POST` | `admin/resource/knowledge-points/store` | `tiku` | 是 | `question-bank:configure` |
| `POST` | `admin/resource/knowledge-points/update` | `tiku` | 是 | `question-bank:configure` |
| `POST` | `admin/resource/knowledge-points/batch-store` | `tiku` | 是 | `question-bank:import` |
| `GET` | `admin/resource/knowledge-points/get-knowledge-relations` | `tiku` | 否 | `question-bank:read` |
| `GET` | `admin/resource/subject/get-statistics` | `tiku` | 否 | `question-bank:read` |
| `GET` | `admin/resource/exercise-tag-system/get-categories` | `tiku` | 否 | `question-bank:read` |
| `POST` | `admin/resource/exercise-tag-system/save-category` | `tiku` | 是 | `question-bank:configure` |
| `GET` | `admin/resource/exercise-tag-system/get-groups` | `tiku` | 否 | `question-bank:read` |
| `POST` | `admin/resource/exercise-tag-system/save-group` | `tiku` | 是 | `question-bank:configure` |
| `GET` | `admin/resource/exercise-tag-system/get-nodes` | `tiku` | 否 | `question-bank:read` |
| `POST` | `admin/resource/exercise-tag-system/save-node` | `tiku` | 是 | `question-bank:configure` |
| `GET` | `admin/resource/tag/get-tag-options` | `tiku` | 否 | `question-bank:read` |
| `GET` | `resource/exercise-type/list` | `tiku` | 否 | `question-bank:read` |
| `POST` | `resource/exercise-type/update` | `tiku` | 是 | `question-bank:configure` |
| `GET` | `resource/exercise-type/tag-group-list` | `tiku` | 否 | `question-bank:read` |
| `POST` | `admin/resource/guide-page/list` | `tiku` | 否 | `question-bank:read` |
| `GET` | `admin/resource/guide-page/detail` | `tiku` | 否 | `question-bank:read` |
| `POST` | `admin/resource/guide-page/save` | `tiku` | 是 | `question-bank:configure` |
| `POST` | `admin/resource/exercise/get-exercise-list` | `tiku` | 否 | `question-bank:edit` |
| `GET` | `admin/resource/exercise/get-exercise` | `tiku` | 否 | `question-bank:edit` |
| `POST` | `admin/resource/exercise/store-exercise` | `tiku` | 是 | `question-bank:edit` |
| `POST` | `admin/resource/exercise/update-exercise` | `tiku` | 是 | `question-bank:edit` |
| `POST` | `admin/resource/exercise/relation-exercise-item` | `tiku` | 是 | `question-bank:edit` |
| `GET` | `admin/resource/exercise-similar-set/detail` | `tiku` | 否 | `question-bank:read` |
| `POST` | `admin/resource/exercise/batch-import` | `tiku` | 是 | `question-bank:import` |
| `GET` | `admin/resource/exercise/import-task-status` | `tiku` | 否 | `question-bank:import` |
| `POST` | `admin/resource/exercise-dedup/check` | `tiku` | 否 | `question-bank:import` |
| `GET` | `admin/resource/pdf-ocr/list` | `tiku` | 否 | `question-bank:import` |
| `GET` | `admin/resource/pdf-ocr/detail` | `tiku` | 否 | `question-bank:import` |
| `POST` | `parse/question` | `ocr` | 是 | `question-bank:import` |
| `POST` | `tasks/batch` | `ocr` | 否 | `question-bank:import` |
| `GET` | `resource/exercise-type/render-package-list` | `tiku` | 否 | `question-bank:read` |
| `POST` | `resource/exercise-type/render-packages-by-exercises` | `tiku` | 否 | `question-bank:read` |
| `GET` | `resource/exercise-type/render-package-info` | `tiku` | 否 | `question-bank:read` |
| `POST` | `resource/exercise-type/create-render-package` | `tiku` | 是 | `question-bank:configure` |
| `POST` | `resource/exercise-type/copy-render-package` | `tiku` | 是 | `question-bank:configure` |
| `GET` | `admin/resource/exam-paper/list` | `tiku` | 否 | `question-bank:read` |
| `GET` | `admin/resource/exam-paper/detail` | `tiku` | 否 | `question-bank:edit` |
| `POST` | `admin/resource/exam-paper/copy` | `tiku` | 是 | `question-bank:edit` |
| `GET` | `admin/resource/practice/list` | `tiku` | 否 | `question-bank:read` |
| `GET` | `admin/resource/practice/detail` | `tiku` | 否 | `question-bank:edit` |
| `POST` | `admin/resource/practice/create` | `tiku` | 是 | `question-bank:publish` |
| `GET` | `admin/resource/assessment/list` | `tiku` | 否 | `question-bank:read` |
| `GET` | `admin/resource/assessment/detail` | `tiku` | 否 | `question-bank:edit` |
| `POST` | `admin/resource/assessment/copy` | `tiku` | 是 | `question-bank:edit` |
| `GET` | `admin/resource/adaptive-assessment/list` | `tiku` | 否 | `question-bank:read` |
| `GET` | `admin/resource/adaptive-assessment/detail` | `tiku` | 否 | `question-bank:edit` |
| `POST` | `admin/resource/adaptive-assessment/copy` | `tiku` | 是 | `question-bank:edit` |
| `GET` | `admin/resource/adaptive-assessment/level-template/list` | `tiku` | 否 | `question-bank:read` |
| `POST` | `admin/resource/adaptive-assessment/level-template/save` | `tiku` | 是 | `question-bank:configure` |
| `GET` | `admin/resource/paper-document/list` | `tiku` | 否 | `question-bank:read` |
| `GET` | `admin/resource/paper-document/detail` | `tiku` | 否 | `question-bank:edit` |
| `POST` | `admin/resource/paper-document/batchSave` | `tiku` | 是 | `question-bank:publish` |
| `GET` | `admin/resource/reference/check` | `tiku` | 否 | `question-bank:read` |
| `GET` | `admin/resource/practice-page-config/list` | `tiku` | 否 | `question-bank:read` |
| `GET` | `admin/resource/practice-page-config/detail` | `tiku` | 否 | `question-bank:edit` |
| `POST` | `admin/resource/practice-page-config/save-group` | `tiku` | 是 | `question-bank:configure` |
| `POST` | `admin/resource/practice-page-config/add-practice-config` | `tiku` | 是 | `question-bank:configure` |
| `POST` | `admin/resource/practice-page-config/query-original-covers` | `tiku` | 否 | `question-bank:read` |
| `POST` | `admin/resource/practice-button-template/list` | `tiku` | 否 | `question-bank:read` |
| `POST` | `admin/resource/practice-button-template/save` | `tiku` | 是 | `question-bank:configure` |
| `GET` | `admin/resource/web-exam-category/list` | `tiku` | 否 | `question-bank:read` |
| `GET` | `admin/resource/web-exam-publish/subject-cards` | `tiku` | 否 | `question-bank:read` |
| `GET` | `admin/resource/web-exam-publish/papers` | `tiku` | 否 | `question-bank:read` |
