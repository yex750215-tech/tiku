# 02. 题型结构与富文本 Schema 规范（MCP 权威契约）

本文档提取自 `weixue-question-bank` MCP 工具列表（`question_type_list`、`question_type_admin_list` 及核心入库工具 JSON Schema），作为本地题库构造与校验的官方数据契约。

## 一、系统支持大题型矩阵（共 16 种）

| type_id | typeCode | 题型名称 | 允许MCP创建 | 渲染包(PC/H5) | 子题型结构 |
|---|---|---|---|---|---|
| 1 | `cloze_fill` | 完型填空题 | 受限/复合 | 7 / 7 | 独立题型（无嵌套子题型） |
| 2 | `reading` | 阅读题 | 是 | 18 / 5 | 选择题(`single_choice`)、多选题(`multiple_choice`)、插空(`insert_sentence`)、简答(`short_answer`)、点选(`click_sentence`) |
| 3 | `listening` | 听力理解题 | 是 | 7 / 9 | 单选(`single_choice`)、多选(`multiple_choice`)、精听(`intensive_listening`) |
| 5 | `speaking` | 一题多问口语题 | 是 | 4 / 0 | 独立题型（无嵌套子题型） |
| 6 | `writing` | 写作题 | 是 | 13 / 1 | 独立题型（无嵌套子题型） |
| 14 | `listening_cloze_fill` | 听力完形填空题 | 受限/复合 | 0 / 0 | 独立题型（无嵌套子题型） |
| 7 | `single_choice` | 单选题（平铺选项） | 是 | 7 / 2 | 独立题型（无嵌套子题型） |
| 26 | `single_choice_dropdown` | 单选题（下拉选项） | 受限/复合 | 0 / 0 | 独立题型（无嵌套子题型） |
| 18 | `group_reading` | 雅思阅读 | 是 | 10 / 2 | 单选题组(`single_choice_group`)、选词完形题组(`cloze_choice_group`)、多选题组(`multiple_choice_group`)、判断题组(`judgment_group`)、填空题组(`completion_group`)、匹配题组(`matching_group`)、流程图题组(`flowchart_group`)、标签标注题组(`labelling_group`)、简答题组(`short_answer_group`) |
| 8 | `multiple_choice` | 多选题 | 是 | 3 / 1 | 独立题型（无嵌套子题型） |
| 15 | `group_listening` | 雅思听力 | 是 | 11 / 5 | 单选题组(`single_choice_group`)、多选题组(`multiple_choice_group`)、判断题组(`judgment_group`)、填空题组(`completion_group`)、配对题组(`matching_group`)、流程图题组(`flowchart_group`)、标签标注题组(`labelling_group`)、简答题组(`short_answer_group`) |
| 4 | `close_fill_drag` | 完形填空拖拽题 | 受限/复合 | 5 / 2 | 独立题型（无嵌套子题型） |
| 23 | `group_writing` | 雅思写作 | 受限/复合 | 2 / 0 | 独立题型（无嵌套子题型） |
| 27 | `fill_blank` | 填空题 | 是 | 7 / 0 | 独立题型（无嵌套子题型） |
| 9 | `short_answer` | 简答题 | 是 | 0 / 0 | 独立题型（无嵌套子题型） |
| 30 | `sat_reading` | SAT阅读题 | 受限/复合 | 1 / 0 | 独立题型（无嵌套子题型） |

## 二、题型与业务标签组关联定义（`question_type_tag_group_list`）

- **1. 托福**：`1:托福阅读`
- **3. 雅思**：
- **4. 航母**：`6:福建`

## 三、核心入库与校验工具完整 JSON Schema

> **实操关键约束**：
> 1. 所有 `*_is_rich: true` 的字段均**必须**传入 `PortableText` 对象数组，禁止传空字符串 `""`（例如填空题 `fill_blank` 的 `item_list[0].text` 即使题干已在 `content` 中，当 `text_is_rich: true` 时也必须传 `PortableText` 数组或设置为空富文本块）。
> 2. 批量导入推荐优先使用 `question_import_submit`（支持 `idempotencyKey` 幂等键，单批建议 20~30 题，并通过 `question_import_status` 轮询异步结果）。
> 3. 配图务必先经 `question_asset_upload_image` 上传至阿里云 OSS 后，再把返回 URL 写入 `PortableText` 的 `image` 节点 `src`。
> 4. 本地参考文档详见 [../题库数据结构规范.md](../题库数据结构规范.md)，二者配合使用可覆盖前端编辑器字段与 MCP 接口入参全部细节。

### `portable_text_convert`

Convert text, line breaks, and LaTeX delimited by $...$, $$...$$, \(...\), or \[...\] to Weixue Portable Text JSON. Requires the editor connection token.

```json
{
  "additionalProperties": false,
  "type": "object",
  "required": [
    "text"
  ],
  "properties": {
    "text": {
      "minLength": 1,
      "maxLength": 20000,
      "type": "string"
    }
  }
}
```

### `question_validate`

Check the selected subjects, choices and correct choice of a single-choice draft before saving.

```json
{
  "additionalProperties": false,
  "type": "object",
  "required": [
    "question"
  ],
  "properties": {
    "question": {
      "additionalProperties": false,
      "type": "object",
      "required": [
        "subjectIds",
        "typeCode",
        "title",
        "stem",
        "options",
        "answerOptionKey"
      ],
      "properties": {
        "subjectIds": {
          "minItems": 1,
          "maxItems": 50,
          "uniqueItems": true,
          "type": "array",
          "items": {
            "minimum": 1,
            "maximum": 9007199254740991,
            "multipleOf": 1,
            "type": "number"
          }
        },
        "typeCode": {
          "const": "single_choice",
          "type": "string"
        },
        "title": {
          "minLength": 1,
          "maxLength": 500,
          "type": "string"
        },
        "stem": {
          "minLength": 1,
          "maxLength": 20000,
          "type": "string"
        },
        "options": {
          "minItems": 2,
          "maxItems": 20,
          "type": "array",
          "items": {
            "additionalProperties": false,
            "type": "object",
            "required": [
              "key",
              "text"
            ],
            "properties": {
              "key": {
                "minLength": 1,
                "maxLength": 40,
                "type": "string"
              },
              "text": {
                "minLength": 1,
                "maxLength": 10000,
                "type": "string"
              }
            }
          }
        },
        "answerOptionKey": {
          "minLength": 1,
          "maxLength": 40,
          "type": "string"
        }
      }
    }
  }
}
```

### `question_create`

Create one single-choice source question. LaTeX in stems or options requires the editor connection token. Keep the same request key when checking or retrying the same submission.

```json
{
  "additionalProperties": false,
  "type": "object",
  "required": [
    "idempotencyKey",
    "question"
  ],
  "properties": {
    "idempotencyKey": {
      "pattern": "^[A-Za-z0-9_.:-]{1,128}$",
      "type": "string"
    },
    "question": {
      "additionalProperties": false,
      "type": "object",
      "required": [
        "subjectIds",
        "typeCode",
        "title",
        "stem",
        "options",
        "answerOptionKey"
      ],
      "properties": {
        "subjectIds": {
          "minItems": 1,
          "maxItems": 50,
          "uniqueItems": true,
          "type": "array",
          "items": {
            "minimum": 1,
            "maximum": 9007199254740991,
            "multipleOf": 1,
            "type": "number"
          }
        },
        "typeCode": {
          "const": "single_choice",
          "type": "string"
        },
        "title": {
          "minLength": 1,
          "maxLength": 500,
          "type": "string"
        },
        "stem": {
          "minLength": 1,
          "maxLength": 20000,
          "type": "string"
        },
        "options": {
          "minItems": 2,
          "maxItems": 20,
          "type": "array",
          "items": {
            "additionalProperties": false,
            "type": "object",
            "required": [
              "key",
              "text"
            ],
            "properties": {
              "key": {
                "minLength": 1,
                "maxLength": 40,
                "type": "string"
              },
              "text": {
                "minLength": 1,
                "maxLength": 10000,
                "type": "string"
              }
            }
          }
        },
        "answerOptionKey": {
          "minLength": 1,
          "maxLength": 40,
          "type": "string"
        }
      }
    }
  }
}
```

### `question_create_authored`

新建单选、多选、简答、填空、写作、口语、阅读、听力及对应题组。题干、选项和解析可用 $...$ 表示行内 LaTeX，用 $$...$$ 表示独立公式。可用 images 上传 PNG、JPEG、WebP 或 GIF 的 Base64 数据，按顺序嵌入题干或公共材料。正确选项从 1 开始。需要编辑器转换凭据。

```json
{
  "additionalProperties": false,
  "type": "object",
  "required": [
    "title",
    "subjectIds",
    "question",
    "idempotencyKey"
  ],
  "properties": {
    "title": {
      "minLength": 1,
      "maxLength": 500,
      "pattern": "\\S",
      "type": "string"
    },
    "subjectIds": {
      "minItems": 1,
      "maxItems": 50,
      "uniqueItems": true,
      "type": "array",
      "items": {
        "minimum": 1,
        "maximum": 9007199254740991,
        "multipleOf": 1,
        "type": "number"
      }
    },
    "question": {
      "anyOf": [
        {
          "additionalProperties": false,
          "type": "object",
          "required": [
            "typeCode",
            "stem",
            "options",
            "correctOptions"
          ],
          "properties": {
            "typeCode": {
              "const": "single_choice",
              "type": "string"
            },
            "stem": {
              "minLength": 1,
              "maxLength": 20000,
              "pattern": "\\S",
              "type": "string"
            },
            "options": {
              "minItems": 2,
              "maxItems": 20,
              "type": "array",
              "items": {
                "minLength": 1,
                "maxLength": 20000,
                "pattern": "\\S",
                "type": "string"
              }
            },
            "correctOptions": {
              "minItems": 1,
              "maxItems": 1,
              "type": "array",
              "items": {
                "minimum": 1,
                "maximum": 20,
                "multipleOf": 1,
                "type": "number"
              }
            },
            "analysis": {
              "minLength": 1,
              "maxLength": 20000,
              "pattern": "\\S",
              "type": "string"
            }
          }
        },
        {
          "additionalProperties": false,
          "type": "object",
          "required": [
            "typeCode",
            "stem",
            "options",
            "correctOptions"
          ],
          "properties": {
            "typeCode": {
              "const": "multiple_choice",
              "type": "string"
            },
            "stem": {
              "minLength": 1,
              "maxLength": 20000,
              "pattern": "\\S",
              "type": "string"
            },
            "options": {
              "minItems": 2,
              "maxItems": 20,
              "type": "array",
              "items": {
                "minLength": 1,
                "maxLength": 20000,
                "pattern": "\\S",
                "type": "string"
              }
            },
            "correctOptions": {
              "minItems": 2,
              "maxItems": 20,
              "uniqueItems": true,
              "type": "array",
              "items": {
                "minimum": 1,
                "maximum": 20,
                "multipleOf": 1,
                "type": "number"
              }
            },
            "analysis": {
              "minLength": 1,
              "maxLength": 20000,
              "pattern": "\\S",
              "type": "string"
            }
          }
        },
        {
          "additionalProperties": false,
          "type": "object",
          "required": [
            "typeCode",
            "material",
            "items"
          ],
          "properties": {
            "typeCode": {
              "const": "short_answer",
              "type": "string"
            },
            "material": {
              "minLength": 1,
              "maxLength": 20000,
              "pattern": "\\S",
              "type": "string"
            },
            "items": {
              "minItems": 1,
              "maxItems": 20,
              "type": "array",
              "items": {
                "additionalProperties": false,
                "type": "object",
                "required": [
                  "stem",
                  "referenceAnswer"
                ],
                "properties": {
                  "stem": {
                    "minLength": 1,
                    "maxLength": 20000,
                    "pattern": "\\S",
                    "type": "string"
                  },
                  "referenceAnswer": {
                    "minLength": 1,
                    "maxLength": 20000,
                    "pattern": "\\S",
                    "type": "string"
                  },
                  "analysis": {
                    "minLength": 1,
                    "maxLength": 20000,
                    "pattern": "\\S",
                    "type": "string"
                  }
                }
              }
            }
          }
        },
        {
          "additionalProperties": false,
          "type": "object",
          "required": [
            "typeCode",
            "fragments",
            "answers"
          ],
          "properties": {
            "typeCode": {
              "const": "fill_blank",
              "type": "string"
            },
            "fragments": {
              "minItems": 2,
              "maxItems": 21,
              "type": "array",
              "items": {
                "maxLength": 10000,
                "type": "string"
              }
            },
            "answers": {
              "minItems": 1,
              "maxItems": 20,
              "type": "array",
              "items": {
                "minItems": 1,
                "maxItems": 20,
                "uniqueItems": true,
                "type": "array",
                "items": {
                  "minLength": 1,
                  "maxLength": 500,
                  "pattern": "\\S",
                  "type": "string"
                }
              }
            },
            "analysis": {
              "minLength": 1,
              "maxLength": 20000,
              "pattern": "\\S",
              "type": "string"
            }
          }
        },
        {
          "additionalProperties": false,
          "type": "object",
          "required": [
            "typeCode",
            "stem"
          ],
          "properties": {
            "typeCode": {
              "const": "writing",
              "type": "string"
            },
            "stem": {
              "minLength": 1,
              "maxLength": 20000,
              "pattern": "\\S",
              "type": "string"
            },
            "material": {
              "minLength": 1,
              "maxLength": 20000,
              "pattern": "\\S",
              "type": "string"
            },
            "instruction": {
              "minLength": 1,
              "maxLength": 20000,
              "pattern": "\\S",
              "type": "string"
            },
            "referenceAnswer": {
              "minLength": 1,
              "maxLength": 20000,
              "pattern": "\\S",
              "type": "string"
            },
            "analysis": {
              "minLength": 1,
              "maxLength": 20000,
              "pattern": "\\S",
              "type": "string"
            }
          }
        },
        {
          "additionalProperties": false,
          "type": "object",
          "required": [
            "typeCode",
            "material",
            "audio",
            "items"
          ],
          "properties": {
            "typeCode": {
              "const": "speaking",
              "type": "string"
            },
            "material": {
              "minLength": 1,
              "maxLength": 20000,
              "pattern": "\\S",
              "type": "string"
            },
            "audio": {
              "minItems": 1,
              "maxItems": 10,
              "type": "array",
              "items": {
                "additionalProperties": false,
                "type": "object",
                "required": [
                  "url",
                  "fileName"
                ],
                "properties": {
                  "id": {
                    "minimum": 1,
                    "maximum": 9007199254740991,
                    "multipleOf": 1,
                    "type": "number"
                  },
                  "url": {
                    "pattern": "^https://[^\\s]+$",
                    "maxLength": 2048,
                    "type": "string"
                  },
                  "fileName": {
                    "minLength": 1,
                    "maxLength": 500,
                    "pattern": "\\S",
                    "type": "string"
                  },
                  "catalog": {
                    "minimum": 0,
                    "maximum": 9007199254740991,
                    "multipleOf": 1,
                    "type": "number"
                  }
                }
              }
            },
            "items": {
              "minItems": 1,
              "maxItems": 20,
              "type": "array",
              "items": {
                "additionalProperties": false,
                "type": "object",
                "required": [
                  "stem",
                  "responseSeconds"
                ],
                "properties": {
                  "stem": {
                    "minLength": 1,
                    "maxLength": 20000,
                    "pattern": "\\S",
                    "type": "string"
                  },
                  "thinkSeconds": {
                    "minimum": 0,
                    "maximum": 9007199254740991,
                    "multipleOf": 1,
                    "type": "number"
                  },
                  "responseSeconds": {
                    "minimum": 1,
                    "maximum": 9007199254740991,
                    "multipleOf": 1,
                    "type": "number"
                  },
                  "material": {
                    "minLength": 1,
                    "maxLength": 20000,
                    "pattern": "\\S",
                    "type": "string"
                  },
                  "audio": {
                    "minItems": 1,
                    "maxItems": 10,
                    "type": "array",
                    "items": {
                      "additionalProperties": false,
                      "type": "object",
                      "required": [
                        "url",
                        "fileName"
                      ],
                      "properties": {
                        "id": {
                          "minimum": 1,
                          "maximum": 9007199254740991,
                          "multipleOf": 1,
                          "type": "number"
                        },
                        "url": {
                          "pattern": "^https://[^\\s]+$",
                          "maxLength": 2048,
                          "type": "string"
                        },
                        "fileName": {
                          "minLength": 1,
                          "maxLength": 500,
                          "pattern": "\\S",
                          "type": "string"
                        },
                        "catalog": {
                          "minimum": 0,
                          "maximum": 9007199254740991,
                          "multipleOf": 1,
                          "type": "number"
                        }
                      }
                    }
                  },
                  "answerAudio": {
                    "minItems": 1,
                    "maxItems": 10,
                    "type": "array",
                    "items": {
                      "additionalProperties": false,
                      "type": "object",
                      "required": [
                        "url",
                        "fileName"
                      ],
                      "properties": {
                        "id": {
                          "minimum": 1,
                          "maximum": 9007199254740991,
                          "multipleOf": 1,
                          "type": "number"
                        },
                        "url": {
                          "pattern": "^https://[^\\s]+$",
                          "maxLength": 2048,
                          "type": "string"
                        },
                        "fileName": {
                          "minLength": 1,
                          "maxLength": 500,
                          "pattern": "\\S",
                          "type": "string"
                        },
                        "catalog": {
                          "minimum": 0,
                          "maximum": 9007199254740991,
                          "multipleOf": 1,
                          "type": "number"
                        }
                      }
                    }
                  },
                  "referenceAnswer": {
                    "minLength": 1,
                    "maxLength": 20000,
                    "pattern": "\\S",
                    "type": "string"
                  },
                  "analysis": {
                    "minLength": 1,
                    "maxLength": 20000,
                    "pattern": "\\S",
                    "type": "string"
                  }
                }
              }
            }
          }
        },
        {
          "additionalProperties": false,
          "type": "object",
          "required": [
            "typeCode",
            "material",
            "items"
          ],
          "properties": {
            "typeCode": {
              "const": "reading",
              "type": "string"
            },
            "material": {
              "minLength": 1,
              "maxLength": 20000,
              "pattern": "\\S",
              "type": "string"
            },
            "items": {
              "minItems": 1,
              "maxItems": 20,
              "type": "array",
              "items": {
                "anyOf": [
                  {
                    "additionalProperties": false,
                    "type": "object",
                    "required": [
                      "typeCode",
                      "stem",
                      "options",
                      "correctOptions"
                    ],
                    "properties": {
                      "typeCode": {
                        "const": "single_choice",
                        "type": "string"
                      },
                      "stem": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "options": {
                        "minItems": 2,
                        "maxItems": 20,
                        "type": "array",
                        "items": {
                          "minLength": 1,
                          "maxLength": 20000,
                          "pattern": "\\S",
                          "type": "string"
                        }
                      },
                      "correctOptions": {
                        "minItems": 1,
                        "maxItems": 1,
                        "type": "array",
                        "items": {
                          "minimum": 1,
                          "maximum": 20,
                          "multipleOf": 1,
                          "type": "number"
                        }
                      },
                      "analysis": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      }
                    }
                  },
                  {
                    "additionalProperties": false,
                    "type": "object",
                    "required": [
                      "typeCode",
                      "stem",
                      "options",
                      "correctOptions"
                    ],
                    "properties": {
                      "typeCode": {
                        "const": "multiple_choice",
                        "type": "string"
                      },
                      "stem": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "options": {
                        "minItems": 2,
                        "maxItems": 20,
                        "type": "array",
                        "items": {
                          "minLength": 1,
                          "maxLength": 20000,
                          "pattern": "\\S",
                          "type": "string"
                        }
                      },
                      "correctOptions": {
                        "minItems": 2,
                        "maxItems": 20,
                        "uniqueItems": true,
                        "type": "array",
                        "items": {
                          "minimum": 1,
                          "maximum": 20,
                          "multipleOf": 1,
                          "type": "number"
                        }
                      },
                      "analysis": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      }
                    }
                  },
                  {
                    "additionalProperties": false,
                    "type": "object",
                    "required": [
                      "typeCode",
                      "stem"
                    ],
                    "properties": {
                      "typeCode": {
                        "const": "short_answer",
                        "type": "string"
                      },
                      "stem": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "referenceAnswer": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "analysis": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      }
                    }
                  }
                ]
              }
            }
          }
        },
        {
          "additionalProperties": false,
          "type": "object",
          "required": [
            "typeCode",
            "audio",
            "items"
          ],
          "properties": {
            "typeCode": {
              "const": "listening",
              "type": "string"
            },
            "material": {
              "minLength": 1,
              "maxLength": 20000,
              "pattern": "\\S",
              "type": "string"
            },
            "audio": {
              "minItems": 1,
              "maxItems": 10,
              "type": "array",
              "items": {
                "additionalProperties": false,
                "type": "object",
                "required": [
                  "url",
                  "fileName"
                ],
                "properties": {
                  "id": {
                    "minimum": 1,
                    "maximum": 9007199254740991,
                    "multipleOf": 1,
                    "type": "number"
                  },
                  "url": {
                    "pattern": "^https://[^\\s]+$",
                    "maxLength": 2048,
                    "type": "string"
                  },
                  "fileName": {
                    "minLength": 1,
                    "maxLength": 500,
                    "pattern": "\\S",
                    "type": "string"
                  },
                  "catalog": {
                    "minimum": 0,
                    "maximum": 9007199254740991,
                    "multipleOf": 1,
                    "type": "number"
                  }
                }
              }
            },
            "items": {
              "minItems": 1,
              "maxItems": 20,
              "type": "array",
              "items": {
                "anyOf": [
                  {
                    "additionalProperties": false,
                    "type": "object",
                    "required": [
                      "typeCode",
                      "stem",
                      "options",
                      "correctOptions"
                    ],
                    "properties": {
                      "typeCode": {
                        "const": "single_choice",
                        "type": "string"
                      },
                      "stem": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "options": {
                        "minItems": 2,
                        "maxItems": 20,
                        "type": "array",
                        "items": {
                          "minLength": 1,
                          "maxLength": 20000,
                          "pattern": "\\S",
                          "type": "string"
                        }
                      },
                      "correctOptions": {
                        "minItems": 1,
                        "maxItems": 1,
                        "type": "array",
                        "items": {
                          "minimum": 1,
                          "maximum": 20,
                          "multipleOf": 1,
                          "type": "number"
                        }
                      },
                      "analysis": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      }
                    }
                  },
                  {
                    "additionalProperties": false,
                    "type": "object",
                    "required": [
                      "typeCode",
                      "stem",
                      "options",
                      "correctOptions"
                    ],
                    "properties": {
                      "typeCode": {
                        "const": "multiple_choice",
                        "type": "string"
                      },
                      "stem": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "options": {
                        "minItems": 2,
                        "maxItems": 20,
                        "type": "array",
                        "items": {
                          "minLength": 1,
                          "maxLength": 20000,
                          "pattern": "\\S",
                          "type": "string"
                        }
                      },
                      "correctOptions": {
                        "minItems": 2,
                        "maxItems": 20,
                        "uniqueItems": true,
                        "type": "array",
                        "items": {
                          "minimum": 1,
                          "maximum": 20,
                          "multipleOf": 1,
                          "type": "number"
                        }
                      },
                      "analysis": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      }
                    }
                  },
                  {
                    "additionalProperties": false,
                    "type": "object",
                    "required": [
                      "typeCode",
                      "stem"
                    ],
                    "properties": {
                      "typeCode": {
                        "const": "short_answer",
                        "type": "string"
                      },
                      "stem": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "referenceAnswer": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "analysis": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      }
                    }
                  }
                ]
              }
            }
          }
        },
        {
          "additionalProperties": false,
          "type": "object",
          "required": [
            "typeCode",
            "groups"
          ],
          "properties": {
            "typeCode": {
              "const": "group_reading",
              "type": "string"
            },
            "material": {
              "minLength": 1,
              "maxLength": 20000,
              "pattern": "\\S",
              "type": "string"
            },
            "instruction": {
              "minLength": 1,
              "maxLength": 20000,
              "pattern": "\\S",
              "type": "string"
            },
            "sectionNumber": {
              "minimum": 1,
              "maximum": 9007199254740991,
              "multipleOf": 1,
              "type": "number"
            },
            "groups": {
              "minItems": 1,
              "maxItems": 10,
              "type": "array",
              "items": {
                "anyOf": [
                  {
                    "additionalProperties": false,
                    "type": "object",
                    "required": [
                      "sourceStartNo",
                      "typeCode",
                      "items"
                    ],
                    "properties": {
                      "sourceStartNo": {
                        "minimum": 1,
                        "maximum": 9007199254740991,
                        "multipleOf": 1,
                        "type": "number"
                      },
                      "instruction": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "materialTitle": {
                        "minLength": 1,
                        "maxLength": 500,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "material": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "typeCode": {
                        "const": "single_choice_group",
                        "type": "string"
                      },
                      "items": {
                        "minItems": 1,
                        "maxItems": 20,
                        "type": "array",
                        "items": {
                          "additionalProperties": false,
                          "type": "object",
                          "required": [
                            "typeCode",
                            "stem",
                            "options",
                            "correctOptions"
                          ],
                          "properties": {
                            "typeCode": {
                              "const": "single_choice",
                              "type": "string"
                            },
                            "stem": {
                              "minLength": 1,
                              "maxLength": 20000,
                              "pattern": "\\S",
                              "type": "string"
                            },
                            "options": {
                              "minItems": 2,
                              "maxItems": 20,
                              "type": "array",
                              "items": {
                                "minLength": 1,
                                "maxLength": 20000,
                                "pattern": "\\S",
                                "type": "string"
                              }
                            },
                            "correctOptions": {
                              "minItems": 1,
                              "maxItems": 1,
                              "type": "array",
                              "items": {
                                "minimum": 1,
                                "maximum": 20,
                                "multipleOf": 1,
                                "type": "number"
                              }
                            },
                            "analysis": {
                              "minLength": 1,
                              "maxLength": 20000,
                              "pattern": "\\S",
                              "type": "string"
                            }
                          }
                        }
                      }
                    }
                  },
                  {
                    "additionalProperties": false,
                    "type": "object",
                    "required": [
                      "sourceStartNo",
                      "typeCode",
                      "items"
                    ],
                    "properties": {
                      "sourceStartNo": {
                        "minimum": 1,
                        "maximum": 9007199254740991,
                        "multipleOf": 1,
                        "type": "number"
                      },
                      "instruction": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "materialTitle": {
                        "minLength": 1,
                        "maxLength": 500,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "material": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "typeCode": {
                        "const": "multiple_choice_group",
                        "type": "string"
                      },
                      "items": {
                        "minItems": 1,
                        "maxItems": 20,
                        "type": "array",
                        "items": {
                          "additionalProperties": false,
                          "type": "object",
                          "required": [
                            "typeCode",
                            "stem",
                            "options",
                            "correctOptions"
                          ],
                          "properties": {
                            "typeCode": {
                              "const": "multiple_choice",
                              "type": "string"
                            },
                            "stem": {
                              "minLength": 1,
                              "maxLength": 20000,
                              "pattern": "\\S",
                              "type": "string"
                            },
                            "options": {
                              "minItems": 2,
                              "maxItems": 20,
                              "type": "array",
                              "items": {
                                "minLength": 1,
                                "maxLength": 20000,
                                "pattern": "\\S",
                                "type": "string"
                              }
                            },
                            "correctOptions": {
                              "minItems": 2,
                              "maxItems": 20,
                              "uniqueItems": true,
                              "type": "array",
                              "items": {
                                "minimum": 1,
                                "maximum": 20,
                                "multipleOf": 1,
                                "type": "number"
                              }
                            },
                            "analysis": {
                              "minLength": 1,
                              "maxLength": 20000,
                              "pattern": "\\S",
                              "type": "string"
                            }
                          }
                        }
                      }
                    }
                  },
                  {
                    "additionalProperties": false,
                    "type": "object",
                    "required": [
                      "sourceStartNo",
                      "typeCode",
                      "subType",
                      "items"
                    ],
                    "properties": {
                      "sourceStartNo": {
                        "minimum": 1,
                        "maximum": 9007199254740991,
                        "multipleOf": 1,
                        "type": "number"
                      },
                      "instruction": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "materialTitle": {
                        "minLength": 1,
                        "maxLength": 500,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "material": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "typeCode": {
                        "const": "completion_group",
                        "type": "string"
                      },
                      "subType": {
                        "anyOf": [
                          {
                            "const": "note_completion",
                            "type": "string"
                          },
                          {
                            "const": "sentence_completion",
                            "type": "string"
                          }
                        ]
                      },
                      "items": {
                        "minItems": 1,
                        "maxItems": 20,
                        "type": "array",
                        "items": {
                          "additionalProperties": false,
                          "type": "object",
                          "required": [
                            "typeCode",
                            "fragments",
                            "answers"
                          ],
                          "properties": {
                            "typeCode": {
                              "const": "fill_blank",
                              "type": "string"
                            },
                            "fragments": {
                              "minItems": 2,
                              "maxItems": 21,
                              "type": "array",
                              "items": {
                                "maxLength": 10000,
                                "type": "string"
                              }
                            },
                            "answers": {
                              "minItems": 1,
                              "maxItems": 20,
                              "type": "array",
                              "items": {
                                "minItems": 1,
                                "maxItems": 20,
                                "uniqueItems": true,
                                "type": "array",
                                "items": {
                                  "minLength": 1,
                                  "maxLength": 500,
                                  "pattern": "\\S",
                                  "type": "string"
                                }
                              }
                            },
                            "analysis": {
                              "minLength": 1,
                              "maxLength": 20000,
                              "pattern": "\\S",
                              "type": "string"
                            }
                          }
                        }
                      }
                    }
                  },
                  {
                    "additionalProperties": false,
                    "type": "object",
                    "required": [
                      "sourceStartNo",
                      "typeCode",
                      "fragments",
                      "options",
                      "correctOptions"
                    ],
                    "properties": {
                      "sourceStartNo": {
                        "minimum": 1,
                        "maximum": 9007199254740991,
                        "multipleOf": 1,
                        "type": "number"
                      },
                      "instruction": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "materialTitle": {
                        "minLength": 1,
                        "maxLength": 500,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "material": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "typeCode": {
                        "const": "matching_group",
                        "type": "string"
                      },
                      "optionTitle": {
                        "minLength": 1,
                        "maxLength": 500,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "fragments": {
                        "minItems": 2,
                        "maxItems": 21,
                        "type": "array",
                        "items": {
                          "maxLength": 10000,
                          "type": "string"
                        }
                      },
                      "options": {
                        "minItems": 2,
                        "maxItems": 20,
                        "type": "array",
                        "items": {
                          "minLength": 1,
                          "maxLength": 20000,
                          "pattern": "\\S",
                          "type": "string"
                        }
                      },
                      "correctOptions": {
                        "minItems": 1,
                        "maxItems": 20,
                        "type": "array",
                        "items": {
                          "minimum": 1,
                          "maximum": 20,
                          "multipleOf": 1,
                          "type": "number"
                        }
                      },
                      "optionReusable": {
                        "type": "boolean"
                      },
                      "analysis": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      }
                    }
                  }
                ]
              }
            }
          }
        },
        {
          "additionalProperties": false,
          "type": "object",
          "required": [
            "typeCode",
            "groups",
            "audio"
          ],
          "properties": {
            "typeCode": {
              "const": "group_listening",
              "type": "string"
            },
            "material": {
              "minLength": 1,
              "maxLength": 20000,
              "pattern": "\\S",
              "type": "string"
            },
            "instruction": {
              "minLength": 1,
              "maxLength": 20000,
              "pattern": "\\S",
              "type": "string"
            },
            "sectionNumber": {
              "minimum": 1,
              "maximum": 9007199254740991,
              "multipleOf": 1,
              "type": "number"
            },
            "groups": {
              "minItems": 1,
              "maxItems": 10,
              "type": "array",
              "items": {
                "anyOf": [
                  {
                    "additionalProperties": false,
                    "type": "object",
                    "required": [
                      "sourceStartNo",
                      "typeCode",
                      "items"
                    ],
                    "properties": {
                      "sourceStartNo": {
                        "minimum": 1,
                        "maximum": 9007199254740991,
                        "multipleOf": 1,
                        "type": "number"
                      },
                      "instruction": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "materialTitle": {
                        "minLength": 1,
                        "maxLength": 500,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "material": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "typeCode": {
                        "const": "single_choice_group",
                        "type": "string"
                      },
                      "items": {
                        "minItems": 1,
                        "maxItems": 20,
                        "type": "array",
                        "items": {
                          "additionalProperties": false,
                          "type": "object",
                          "required": [
                            "typeCode",
                            "stem",
                            "options",
                            "correctOptions"
                          ],
                          "properties": {
                            "typeCode": {
                              "const": "single_choice",
                              "type": "string"
                            },
                            "stem": {
                              "minLength": 1,
                              "maxLength": 20000,
                              "pattern": "\\S",
                              "type": "string"
                            },
                            "options": {
                              "minItems": 2,
                              "maxItems": 20,
                              "type": "array",
                              "items": {
                                "minLength": 1,
                                "maxLength": 20000,
                                "pattern": "\\S",
                                "type": "string"
                              }
                            },
                            "correctOptions": {
                              "minItems": 1,
                              "maxItems": 1,
                              "type": "array",
                              "items": {
                                "minimum": 1,
                                "maximum": 20,
                                "multipleOf": 1,
                                "type": "number"
                              }
                            },
                            "analysis": {
                              "minLength": 1,
                              "maxLength": 20000,
                              "pattern": "\\S",
                              "type": "string"
                            }
                          }
                        }
                      }
                    }
                  },
                  {
                    "additionalProperties": false,
                    "type": "object",
                    "required": [
                      "sourceStartNo",
                      "typeCode",
                      "items"
                    ],
                    "properties": {
                      "sourceStartNo": {
                        "minimum": 1,
                        "maximum": 9007199254740991,
                        "multipleOf": 1,
                        "type": "number"
                      },
                      "instruction": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "materialTitle": {
                        "minLength": 1,
                        "maxLength": 500,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "material": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "typeCode": {
                        "const": "multiple_choice_group",
                        "type": "string"
                      },
                      "items": {
                        "minItems": 1,
                        "maxItems": 20,
                        "type": "array",
                        "items": {
                          "additionalProperties": false,
                          "type": "object",
                          "required": [
                            "typeCode",
                            "stem",
                            "options",
                            "correctOptions"
                          ],
                          "properties": {
                            "typeCode": {
                              "const": "multiple_choice",
                              "type": "string"
                            },
                            "stem": {
                              "minLength": 1,
                              "maxLength": 20000,
                              "pattern": "\\S",
                              "type": "string"
                            },
                            "options": {
                              "minItems": 2,
                              "maxItems": 20,
                              "type": "array",
                              "items": {
                                "minLength": 1,
                                "maxLength": 20000,
                                "pattern": "\\S",
                                "type": "string"
                              }
                            },
                            "correctOptions": {
                              "minItems": 2,
                              "maxItems": 20,
                              "uniqueItems": true,
                              "type": "array",
                              "items": {
                                "minimum": 1,
                                "maximum": 20,
                                "multipleOf": 1,
                                "type": "number"
                              }
                            },
                            "analysis": {
                              "minLength": 1,
                              "maxLength": 20000,
                              "pattern": "\\S",
                              "type": "string"
                            }
                          }
                        }
                      }
                    }
                  },
                  {
                    "additionalProperties": false,
                    "type": "object",
                    "required": [
                      "sourceStartNo",
                      "typeCode",
                      "subType",
                      "items"
                    ],
                    "properties": {
                      "sourceStartNo": {
                        "minimum": 1,
                        "maximum": 9007199254740991,
                        "multipleOf": 1,
                        "type": "number"
                      },
                      "instruction": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "materialTitle": {
                        "minLength": 1,
                        "maxLength": 500,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "material": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "typeCode": {
                        "const": "completion_group",
                        "type": "string"
                      },
                      "subType": {
                        "anyOf": [
                          {
                            "const": "note_completion",
                            "type": "string"
                          },
                          {
                            "const": "sentence_completion",
                            "type": "string"
                          }
                        ]
                      },
                      "items": {
                        "minItems": 1,
                        "maxItems": 20,
                        "type": "array",
                        "items": {
                          "additionalProperties": false,
                          "type": "object",
                          "required": [
                            "typeCode",
                            "fragments",
                            "answers"
                          ],
                          "properties": {
                            "typeCode": {
                              "const": "fill_blank",
                              "type": "string"
                            },
                            "fragments": {
                              "minItems": 2,
                              "maxItems": 21,
                              "type": "array",
                              "items": {
                                "maxLength": 10000,
                                "type": "string"
                              }
                            },
                            "answers": {
                              "minItems": 1,
                              "maxItems": 20,
                              "type": "array",
                              "items": {
                                "minItems": 1,
                                "maxItems": 20,
                                "uniqueItems": true,
                                "type": "array",
                                "items": {
                                  "minLength": 1,
                                  "maxLength": 500,
                                  "pattern": "\\S",
                                  "type": "string"
                                }
                              }
                            },
                            "analysis": {
                              "minLength": 1,
                              "maxLength": 20000,
                              "pattern": "\\S",
                              "type": "string"
                            }
                          }
                        }
                      }
                    }
                  },
                  {
                    "additionalProperties": false,
                    "type": "object",
                    "required": [
                      "sourceStartNo",
                      "typeCode",
                      "fragments",
                      "options",
                      "correctOptions"
                    ],
                    "properties": {
                      "sourceStartNo": {
                        "minimum": 1,
                        "maximum": 9007199254740991,
                        "multipleOf": 1,
                        "type": "number"
                      },
                      "instruction": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "materialTitle": {
                        "minLength": 1,
                        "maxLength": 500,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "material": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "typeCode": {
                        "const": "matching_group",
                        "type": "string"
                      },
                      "optionTitle": {
                        "minLength": 1,
                        "maxLength": 500,
                        "pattern": "\\S",
                        "type": "string"
                      },
                      "fragments": {
                        "minItems": 2,
                        "maxItems": 21,
                        "type": "array",
                        "items": {
                          "maxLength": 10000,
                          "type": "string"
                        }
                      },
                      "options": {
                        "minItems": 2,
                        "maxItems": 20,
                        "type": "array",
                        "items": {
                          "minLength": 1,
                          "maxLength": 20000,
                          "pattern": "\\S",
                          "type": "string"
                        }
                      },
                      "correctOptions": {
                        "minItems": 1,
                        "maxItems": 20,
                        "type": "array",
                        "items": {
                          "minimum": 1,
                          "maximum": 20,
                          "multipleOf": 1,
                          "type": "number"
                        }
                      },
                      "optionReusable": {
                        "type": "boolean"
                      },
                      "analysis": {
                        "minLength": 1,
                        "maxLength": 20000,
                        "pattern": "\\S",
                        "type": "string"
                      }
                    }
                  }
                ]
              }
            },
            "audio": {
              "minItems": 1,
              "maxItems": 10,
              "type": "array",
              "items": {
                "additionalProperties": false,
                "type": "object",
                "required": [
                  "url",
                  "fileName"
                ],
                "properties": {
                  "id": {
                    "minimum": 1,
                    "maximum": 9007199254740991,
                    "multipleOf": 1,
                    "type": "number"
                  },
                  "url": {
                    "pattern": "^https://[^\\s]+$",
                    "maxLength": 2048,
                    "type": "string"
                  },
                  "fileName": {
                    "minLength": 1,
                    "maxLength": 500,
                    "pattern": "\\S",
                    "type": "string"
                  },
                  "catalog": {
                    "minimum": 0,
                    "maximum": 9007199254740991,
                    "multipleOf": 1,
                    "type": "number"
                  }
                }
              }
            }
          }
        }
      ]
    },
    "images": {
      "minItems": 1,
      "maxItems": 4,
      "type": "array",
      "items": {
        "additionalProperties": false,
        "type": "object",
        "required": [
          "mimeType",
          "data"
        ],
        "properties": {
          "mimeType": {
            "anyOf": [
              {
                "const": "image/png",
                "type": "string"
              },
              {
                "const": "image/jpeg",
                "type": "string"
              },
              {
                "const": "image/webp",
                "type": "string"
              },
              {
                "const": "image/gif",
                "type": "string"
              }
            ]
          },
          "data": {
            "minLength": 4,
            "maxLength": 5592408,
            "type": "string"
          },
          "alt": {
            "maxLength": 500,
            "type": "string"
          },
          "caption": {
            "maxLength": 500,
            "type": "string"
          }
        }
      }
    },
    "idempotencyKey": {
      "pattern": "^[A-Za-z0-9_.:-]{1,128}$",
      "type": "string"
    }
  }
}
```

### `question_import_submit`

异步批量导入已审核的题库保存体。按 list 顺序回配结果。content、analysis 和 *_json 必须是已转换的 Portable Text，type_id 从当前题型目录获取。受理后用 question_import_status 查询 task_id。

```json
{
  "additionalProperties": false,
  "type": "object",
  "required": [
    "list",
    "idempotencyKey"
  ],
  "properties": {
    "list": {
      "minItems": 1,
      "type": "array",
      "items": {
        "additionalProperties": false,
        "type": "object",
        "required": [
          "type",
          "exercise"
        ],
        "properties": {
          "origin_content": {
            "type": "string"
          },
          "type": {
            "minLength": 1,
            "pattern": "\\S",
            "type": "string"
          },
          "material_title": {
            "type": "string"
          },
          "content": {
            "type": "array",
            "items": {
              "additionalProperties": true,
              "type": "object",
              "required": [
                "_type"
              ],
              "properties": {
                "_type": {
                  "minLength": 1,
                  "pattern": "\\S",
                  "type": "string"
                }
              }
            }
          },
          "search_text": {
            "type": "string"
          },
          "instruction_text": {
            "type": "string"
          },
          "instruction_json": {
            "type": "array",
            "items": {
              "additionalProperties": true,
              "type": "object",
              "required": [
                "_type"
              ],
              "properties": {
                "_type": {
                  "minLength": 1,
                  "pattern": "\\S",
                  "type": "string"
                }
              }
            }
          },
          "attachment_title": {
            "type": "array",
            "items": {
              "additionalProperties": true,
              "type": "object",
              "properties": {}
            }
          },
          "material_attachment": {
            "type": "array",
            "items": {
              "additionalProperties": false,
              "type": "object",
              "required": [
                "id",
                "url",
                "file_name",
                "type",
                "catalog",
                "business_type"
              ],
              "properties": {
                "id": {
                  "minimum": 1,
                  "maximum": 9007199254740991,
                  "multipleOf": 1,
                  "type": "number"
                },
                "url": {
                  "minLength": 1,
                  "pattern": "\\S",
                  "type": "string"
                },
                "file_name": {
                  "type": "string"
                },
                "type": {
                  "minimum": 0,
                  "maximum": 9007199254740991,
                  "multipleOf": 1,
                  "type": "number"
                },
                "catalog": {
                  "minimum": 0,
                  "maximum": 9007199254740991,
                  "multipleOf": 1,
                  "type": "number"
                },
                "business_type": {
                  "minLength": 1,
                  "pattern": "\\S",
                  "type": "string"
                }
              }
            }
          },
          "attribute": {
            "additionalProperties": true,
            "type": "object",
            "properties": {}
          },
          "exercise": {
            "additionalProperties": false,
            "type": "object",
            "required": [
              "title",
              "subject_id",
              "type_id"
            ],
            "properties": {
              "title": {
                "type": "string"
              },
              "summary_title": {
                "anyOf": [
                  {
                    "type": "string"
                  },
                  {
                    "type": "array",
                    "items": {
                      "additionalProperties": true,
                      "type": "object",
                      "required": [
                        "_type"
                      ],
                      "properties": {
                        "_type": {
                          "minLength": 1,
                          "pattern": "\\S",
                          "type": "string"
                        }
                      }
                    }
                  }
                ]
              },
              "subject_id": {
                "minItems": 1,
                "uniqueItems": true,
                "type": "array",
                "items": {
                  "minimum": 1,
                  "maximum": 9007199254740991,
                  "multipleOf": 1,
                  "type": "number"
                }
              },
              "type_id": {
                "anyOf": [
                  {
                    "minimum": 1,
                    "maximum": 9007199254740991,
                    "multipleOf": 1,
                    "type": "number"
                  },
                  {
                    "pattern": "^[1-9]\\d*$",
                    "type": "string"
                  }
                ]
              },
              "type": {
                "minLength": 1,
                "pattern": "\\S",
                "type": "string"
              },
              "item_list": {
                "type": "array",
                "items": {
                  "additionalProperties": false,
                  "type": "object",
                  "required": [
                    "type_code",
                    "text"
                  ],
                  "properties": {
                    "id": {
                      "const": 0,
                      "type": "number"
                    },
                    "type_code": {
                      "minLength": 1,
                      "pattern": "\\S",
                      "type": "string"
                    },
                    "sort": {
                      "minimum": 0,
                      "maximum": 9007199254740991,
                      "multipleOf": 1,
                      "type": "number"
                    },
                    "text": {
                      "anyOf": [
                        {
                          "type": "string"
                        },
                        {
                          "type": "array",
                          "items": {
                            "additionalProperties": true,
                            "type": "object",
                            "required": [
                              "_type"
                            ],
                            "properties": {
                              "_type": {
                                "minLength": 1,
                                "pattern": "\\S",
                                "type": "string"
                              }
                            }
                          }
                        }
                      ]
                    },
                    "plain_text": {
                      "type": "string"
                    },
                    "search_text": {
                      "type": "string"
                    },
                    "text_is_rich": {
                      "type": "boolean"
                    },
                    "analysis": {
                      "type": "array",
                      "items": {
                        "additionalProperties": true,
                        "type": "object",
                        "required": [
                          "_type"
                        ],
                        "properties": {
                          "_type": {
                            "minLength": 1,
                            "pattern": "\\S",
                            "type": "string"
                          }
                        }
                      }
                    },
                    "answer": {
                      "type": "array",
                      "items": {
                        "additionalProperties": true,
                        "type": "object",
                        "required": [
                          "_type"
                        ],
                        "properties": {
                          "_type": {
                            "minLength": 1,
                            "pattern": "\\S",
                            "type": "string"
                          }
                        }
                      }
                    },
                    "blanks": {
                      "type": "array",
                      "items": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "additionalProperties": false,
                            "type": "object",
                            "required": [
                              "key"
                            ],
                            "properties": {
                              "key": {
                                "minLength": 1,
                                "pattern": "\\S",
                                "type": "string"
                              },
                              "name": {
                                "type": "string"
                              },
                              "answer": {
                                "type": "string"
                              },
                              "accepted_answers": {
                                "type": "array",
                                "items": {
                                  "type": "string"
                                }
                              }
                            }
                          }
                        ]
                      }
                    },
                    "options": {
                      "type": "array",
                      "items": {
                        "additionalProperties": false,
                        "type": "object",
                        "required": [
                          "text",
                          "is_right"
                        ],
                        "properties": {
                          "id": {
                            "const": 0,
                            "type": "number"
                          },
                          "text": {
                            "anyOf": [
                              {
                                "type": "string"
                              },
                              {
                                "type": "array",
                                "items": {
                                  "additionalProperties": true,
                                  "type": "object",
                                  "required": [
                                    "_type"
                                  ],
                                  "properties": {
                                    "_type": {
                                      "minLength": 1,
                                      "pattern": "\\S",
                                      "type": "string"
                                    }
                                  }
                                }
                              }
                            ]
                          },
                          "text_json": {
                            "type": "array",
                            "items": {
                              "additionalProperties": true,
                              "type": "object",
                              "required": [
                                "_type"
                              ],
                              "properties": {
                                "_type": {
                                  "minLength": 1,
                                  "pattern": "\\S",
                                  "type": "string"
                                }
                              }
                            }
                          },
                          "text_is_rich": {
                            "type": "boolean"
                          },
                          "search_text": {
                            "type": "string"
                          },
                          "is_right": {
                            "type": "boolean"
                          },
                          "sort": {
                            "minimum": 0,
                            "maximum": 9007199254740991,
                            "multipleOf": 1,
                            "type": "number"
                          },
                          "type": {
                            "minimum": 0,
                            "maximum": 9007199254740991,
                            "multipleOf": 1,
                            "type": "number"
                          },
                          "attribute": {
                            "additionalProperties": true,
                            "type": "object",
                            "properties": {}
                          }
                        }
                      }
                    },
                    "attribute": {
                      "additionalProperties": true,
                      "type": "object",
                      "properties": {}
                    }
                  }
                }
              },
              "groups": {
                "type": "array",
                "items": {
                  "additionalProperties": false,
                  "type": "object",
                  "required": [
                    "group_type_code",
                    "source_start_no",
                    "source_end_no",
                    "item_list"
                  ],
                  "properties": {
                    "id": {
                      "const": 0,
                      "type": "number"
                    },
                    "group_type_code": {
                      "minLength": 1,
                      "pattern": "\\S",
                      "type": "string"
                    },
                    "source_start_no": {
                      "minimum": 1,
                      "maximum": 9007199254740991,
                      "multipleOf": 1,
                      "type": "number"
                    },
                    "source_end_no": {
                      "minimum": 1,
                      "maximum": 9007199254740991,
                      "multipleOf": 1,
                      "type": "number"
                    },
                    "question_count": {
                      "minimum": 1,
                      "maximum": 9007199254740991,
                      "multipleOf": 1,
                      "type": "number"
                    },
                    "material_title": {
                      "type": "string"
                    },
                    "material_content": {
                      "type": "string"
                    },
                    "material_content_json": {
                      "type": "array",
                      "items": {
                        "additionalProperties": true,
                        "type": "object",
                        "required": [
                          "_type"
                        ],
                        "properties": {
                          "_type": {
                            "minLength": 1,
                            "pattern": "\\S",
                            "type": "string"
                          }
                        }
                      }
                    },
                    "option_title_json": {
                      "additionalProperties": true,
                      "type": "object",
                      "properties": {}
                    },
                    "instruction_text": {
                      "type": "string"
                    },
                    "instruction_json": {
                      "type": "array",
                      "items": {
                        "additionalProperties": true,
                        "type": "object",
                        "required": [
                          "_type"
                        ],
                        "properties": {
                          "_type": {
                            "minLength": 1,
                            "pattern": "\\S",
                            "type": "string"
                          }
                        }
                      }
                    },
                    "attribute": {
                      "additionalProperties": true,
                      "type": "object",
                      "properties": {}
                    },
                    "sort": {
                      "minimum": 0,
                      "maximum": 9007199254740991,
                      "multipleOf": 1,
                      "type": "number"
                    },
                    "mark": {
                      "type": "string"
                    },
                    "shared_options": {
                      "type": "array",
                      "items": {
                        "additionalProperties": false,
                        "type": "object",
                        "required": [
                          "text"
                        ],
                        "properties": {
                          "id": {
                            "const": 0,
                            "type": "number"
                          },
                          "text": {
                            "type": "string"
                          },
                          "text_json": {
                            "type": "array",
                            "items": {
                              "additionalProperties": true,
                              "type": "object",
                              "required": [
                                "_type"
                              ],
                              "properties": {
                                "_type": {
                                  "minLength": 1,
                                  "pattern": "\\S",
                                  "type": "string"
                                }
                              }
                            }
                          },
                          "attribute": {
                            "additionalProperties": true,
                            "type": "object",
                            "properties": {}
                          },
                          "sort": {
                            "minimum": 0,
                            "maximum": 9007199254740991,
                            "multipleOf": 1,
                            "type": "number"
                          }
                        }
                      }
                    },
                    "item_list": {
                      "minItems": 1,
                      "type": "array",
                      "items": {
                        "additionalProperties": false,
                        "type": "object",
                        "required": [
                          "type_code",
                          "question_count",
                          "text",
                          "text_json"
                        ],
                        "properties": {
                          "id": {
                            "const": 0,
                            "type": "number"
                          },
                          "type_code": {
                            "minLength": 1,
                            "pattern": "\\S",
                            "type": "string"
                          },
                          "question_count": {
                            "minimum": 1,
                            "maximum": 9007199254740991,
                            "multipleOf": 1,
                            "type": "number"
                          },
                          "text": {
                            "type": "string"
                          },
                          "text_json": {
                            "type": "array",
                            "items": {
                              "additionalProperties": true,
                              "type": "object",
                              "required": [
                                "_type"
                              ],
                              "properties": {
                                "_type": {
                                  "minLength": 1,
                                  "pattern": "\\S",
                                  "type": "string"
                                }
                              }
                            }
                          },
                          "search_text": {
                            "type": "string"
                          },
                          "correct_type": {
                            "minimum": 0,
                            "maximum": 9007199254740991,
                            "multipleOf": 1,
                            "type": "number"
                          },
                          "analysis_json": {
                            "type": "array",
                            "items": {
                              "additionalProperties": true,
                              "type": "object",
                              "required": [
                                "_type"
                              ],
                              "properties": {
                                "_type": {
                                  "minLength": 1,
                                  "pattern": "\\S",
                                  "type": "string"
                                }
                              }
                            }
                          },
                          "answer": {
                            "type": "array",
                            "items": {
                              "additionalProperties": true,
                              "type": "object",
                              "required": [
                                "_type"
                              ],
                              "properties": {
                                "_type": {
                                  "minLength": 1,
                                  "pattern": "\\S",
                                  "type": "string"
                                }
                              }
                            }
                          },
                          "attribute": {
                            "additionalProperties": true,
                            "type": "object",
                            "properties": {}
                          },
                          "sort": {
                            "minimum": 0,
                            "maximum": 9007199254740991,
                            "multipleOf": 1,
                            "type": "number"
                          },
                          "mark": {
                            "type": "string"
                          },
                          "options": {
                            "type": "array",
                            "items": {
                              "additionalProperties": false,
                              "type": "object",
                              "required": [
                                "text",
                                "is_right"
                              ],
                              "properties": {
                                "id": {
                                  "const": 0,
                                  "type": "number"
                                },
                                "text": {
                                  "anyOf": [
                                    {
                                      "type": "string"
                                    },
                                    {
                                      "type": "array",
                                      "items": {
                                        "additionalProperties": true,
                                        "type": "object",
                                        "required": [
                                          "_type"
                                        ],
                                        "properties": {
                                          "_type": {
                                            "minLength": 1,
                                            "pattern": "\\S",
                                            "type": "string"
                                          }
                                        }
                                      }
                                    }
                                  ]
                                },
                                "text_json": {
                                  "type": "array",
                                  "items": {
                                    "additionalProperties": true,
                                    "type": "object",
                                    "required": [
                                      "_type"
                                    ],
                                    "properties": {
                                      "_type": {
                                        "minLength": 1,
                                        "pattern": "\\S",
                                        "type": "string"
                                      }
                                    }
                                  }
                                },
                                "text_is_rich": {
                                  "type": "boolean"
                                },
                                "search_text": {
                                  "type": "string"
                                },
                                "is_right": {
                                  "type": "boolean"
                                },
                                "sort": {
                                  "minimum": 0,
                                  "maximum": 9007199254740991,
                                  "multipleOf": 1,
                                  "type": "number"
                                },
                                "type": {
                                  "minimum": 0,
                                  "maximum": 9007199254740991,
                                  "multipleOf": 1,
                                  "type": "number"
                                },
                                "attribute": {
                                  "additionalProperties": true,
                                  "type": "object",
                                  "properties": {}
                                }
                              }
                            }
                          },
                          "answer_points": {
                            "type": "array",
                            "items": {
                              "additionalProperties": false,
                              "type": "object",
                              "required": [
                                "answer_type",
                                "answer_json"
                              ],
                              "properties": {
                                "id": {
                                  "const": 0,
                                  "type": "number"
                                },
                                "label": {
                                  "type": "string"
                                },
                                "marker_key": {
                                  "minLength": 1,
                                  "pattern": "\\S",
                                  "type": "string"
                                },
                                "answer_type": {
                                  "anyOf": [
                                    {
                                      "const": "text",
                                      "type": "string"
                                    },
                                    {
                                      "const": "group_option",
                                      "type": "string"
                                    }
                                  ]
                                },
                                "analysis_json": {
                                  "type": "array",
                                  "items": {
                                    "additionalProperties": true,
                                    "type": "object",
                                    "required": [
                                      "_type"
                                    ],
                                    "properties": {
                                      "_type": {
                                        "minLength": 1,
                                        "pattern": "\\S",
                                        "type": "string"
                                      }
                                    }
                                  }
                                },
                                "answer_json": {
                                  "additionalProperties": false,
                                  "type": "object",
                                  "properties": {
                                    "accepted_answers": {
                                      "type": "array",
                                      "items": {
                                        "type": "string"
                                      }
                                    },
                                    "case_sensitive": {
                                      "type": "boolean"
                                    },
                                    "group_option_indexes": {
                                      "uniqueItems": true,
                                      "type": "array",
                                      "items": {
                                        "minimum": 0,
                                        "maximum": 9007199254740991,
                                        "multipleOf": 1,
                                        "type": "number"
                                      }
                                    }
                                  }
                                },
                                "attribute": {
                                  "additionalProperties": true,
                                  "type": "object",
                                  "properties": {}
                                }
                              }
                            }
                          }
                        }
                      }
                    }
                  }
                }
              },
              "tag": {
                "type": "array",
                "items": {
                  "additionalProperties": false,
                  "type": "object",
                  "required": [
                    "subject_id"
                  ],
                  "properties": {
                    "subject_id": {
                      "minimum": 1,
                      "maximum": 9007199254740991,
                      "multipleOf": 1,
                      "type": "number"
                    },
                    "chapter_id": {
                      "uniqueItems": true,
                      "type": "array",
                      "items": {
                        "minimum": 1,
                        "maximum": 9007199254740991,
                        "multipleOf": 1,
                        "type": "number"
                      }
                    },
                    "knowledge_point_id": {
                      "uniqueItems": true,
                      "type": "array",
                      "items": {
                        "minimum": 1,
                        "maximum": 9007199254740991,
                        "multipleOf": 1,
                        "type": "number"
                      }
                    },
                    "tag_node_ids": {
                      "uniqueItems": true,
                      "type": "array",
                      "items": {
                        "minimum": 1,
                        "maximum": 9007199254740991,
                        "multipleOf": 1,
                        "type": "number"
                      }
                    }
                  }
                }
              },
              "business_title_map": {
                "type": "array",
                "items": {
                  "additionalProperties": false,
                  "type": "object",
                  "required": [
                    "subject_id",
                    "title"
                  ],
                  "properties": {
                    "subject_id": {
                      "minimum": 1,
                      "maximum": 9007199254740991,
                      "multipleOf": 1,
                      "type": "number"
                    },
                    "title": {
                      "type": "string"
                    }
                  }
                }
              },
              "business_pic_map": {
                "type": "array",
                "items": {
                  "additionalProperties": false,
                  "type": "object",
                  "required": [
                    "pic"
                  ],
                  "properties": {
                    "subject_id": {
                      "minimum": 1,
                      "maximum": 9007199254740991,
                      "multipleOf": 1,
                      "type": "number"
                    },
                    "pic": {
                      "minLength": 1,
                      "pattern": "\\S",
                      "type": "string"
                    }
                  }
                }
              }
            }
          }
        }
      }
    },
    "idempotencyKey": {
      "pattern": "^[A-Za-z0-9_.:-]{1,128}$",
      "type": "string"
    }
  }
}
```

### `question_update_text`

使用 question_edit_get 返回的 revision，修改独立单选、多选或简答题的业务标题、现有小题题干、选项、答案或解析。修改公式使用 $...$ 或 $$...$$，保留题目、选项及附件 ID。

```json
{
  "additionalProperties": false,
  "type": "object",
  "required": [
    "questionId",
    "expectedRevision",
    "idempotencyKey"
  ],
  "properties": {
    "questionId": {
      "minimum": 1,
      "maximum": 9007199254740991,
      "multipleOf": 1,
      "type": "number"
    },
    "expectedRevision": {
      "pattern": "^[a-f0-9]{64}$",
      "type": "string"
    },
    "businessTitle": {
      "maxLength": 500,
      "type": "string"
    },
    "item": {
      "additionalProperties": false,
      "type": "object",
      "required": [
        "itemId"
      ],
      "properties": {
        "itemId": {
          "minimum": 1,
          "maximum": 9007199254740991,
          "multipleOf": 1,
          "type": "number"
        },
        "stem": {
          "maxLength": 20000,
          "pattern": "\\S",
          "type": "string"
        },
        "optionTexts": {
          "minItems": 1,
          "maxItems": 20,
          "type": "array",
          "items": {
            "additionalProperties": false,
            "type": "object",
            "required": [
              "optionId",
              "text"
            ],
            "properties": {
              "optionId": {
                "minimum": 1,
                "maximum": 9007199254740991,
                "multipleOf": 1,
                "type": "number"
              },
              "text": {
                "maxLength": 20000,
                "pattern": "\\S",
                "type": "string"
              }
            }
          }
        },
        "correctOptionIds": {
          "minItems": 1,
          "maxItems": 20,
          "uniqueItems": true,
          "type": "array",
          "items": {
            "minimum": 1,
            "maximum": 9007199254740991,
            "multipleOf": 1,
            "type": "number"
          }
        },
        "referenceAnswer": {
          "maxLength": 20000,
          "pattern": "\\S",
          "type": "string"
        },
        "analysis": {
          "maxLength": 20000,
          "type": "string"
        }
      }
    },
    "idempotencyKey": {
      "pattern": "^[A-Za-z0-9_.:-]{1,128}$",
      "type": "string"
    }
  }
}
```

### `question_asset_upload_image`

Upload one image to the question bank editor's OSS directory. Supply raw base64 and the MIME type. Returns the public URL and object key.

```json
{
  "additionalProperties": false,
  "type": "object",
  "required": [
    "mimeType",
    "data",
    "idempotencyKey"
  ],
  "properties": {
    "mimeType": {
      "anyOf": [
        {
          "const": "image/png",
          "type": "string"
        },
        {
          "const": "image/jpeg",
          "type": "string"
        },
        {
          "const": "image/webp",
          "type": "string"
        },
        {
          "const": "image/gif",
          "type": "string"
        }
      ]
    },
    "data": {
      "minLength": 4,
      "maxLength": 5592408,
      "type": "string"
    },
    "idempotencyKey": {
      "pattern": "^[A-Za-z0-9_.:-]{1,128}$",
      "type": "string"
    }
  }
}
```

### `question_dedup_check`

按小题文本查询题库重复项。最多 100 个条目，每个条目使用唯一 client_key 对应查重结果。

```json
{
  "additionalProperties": false,
  "type": "object",
  "required": [
    "items"
  ],
  "properties": {
    "items": {
      "minItems": 1,
      "maxItems": 100,
      "type": "array",
      "items": {
        "additionalProperties": false,
        "type": "object",
        "required": [
          "client_key",
          "text"
        ],
        "properties": {
          "client_key": {
            "minLength": 1,
            "pattern": "\\S",
            "type": "string"
          },
          "text": {
            "minLength": 1,
            "pattern": "\\S",
            "type": "string"
          }
        }
      }
    }
  }
}
```

