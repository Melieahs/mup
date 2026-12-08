// AUTO-GENERATED FILE - DO NOT EDIT.
// Source: schema/manifest.schema.json
// Regenerate with: npm run gen:schema

export const manifestSchema = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://mup.dev/schema/manifest.schema.json",
  "title": "mup package manifest",
  "description": "mup 的唯一内部软件包格式。由发布端从上游源（如 Homebrew Cask）转换生成，客户端只消费本格式。",
  "type": "object",
  "additionalProperties": false,
  "required": [
    "schemaVersion",
    "id",
    "name",
    "version",
    "artifacts"
  ],
  "properties": {
    "schemaVersion": {
      "const": 1
    },
    "id": {
      "type": "string",
      "pattern": "^[a-z0-9][a-z0-9._-]*$",
      "description": "包标识，小写字母/数字/点/下划线/连字符；全局唯一（多源冲突时按源优先级解析）"
    },
    "name": {
      "type": "string",
      "minLength": 1,
      "description": "显示名称"
    },
    "version": {
      "type": "string",
      "minLength": 1,
      "description": "上游版本号，允许非 semver（如 2024.10.1、3.0.20.1）"
    },
    "description": {
      "type": "string"
    },
    "homepage": {
      "type": "string",
      "format": "uri"
    },
    "license": {
      "type": "string",
      "description": "SPDX 标识或原文"
    },
    "vendor": {
      "type": "string",
      "description": "开发者/厂商名称"
    },
    "upstream": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "source"
      ],
      "properties": {
        "source": {
          "type": "string",
          "description": "homebrew-cask | macports | native | other"
        },
        "ref": {
          "type": "string",
          "description": "上游标识，如 cask token"
        },
        "url": {
          "type": "string",
          "format": "uri"
        },
        "syncedAt": {
          "type": "string",
          "format": "date-time"
        },
        "commit": {
          "type": "string",
          "description": "转换时对应的上游 commit（发布端/客户端转换均记录）"
        }
      }
    },
    "os": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "min": {
          "type": "string",
          "description": "最低 macOS 版本，如 11.0"
        },
        "max": {
          "type": "string",
          "description": "最高支持版本（可缺省）"
        },
        "arch": {
          "type": "array",
          "minItems": 1,
          "items": {
            "enum": [
              "x86_64",
              "arm64",
              "universal"
            ]
          }
        }
      }
    },
    "artifacts": {
      "type": "array",
      "minItems": 1,
      "description": "一个包可包含多个 artifact（主应用 + 配套组件）",
      "items": {
        "$ref": "#/$defs/artifact"
      }
    },
    "update": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "strategy": {
          "enum": [
            "managed",
            "self",
            "disabled",
            "manual"
          ],
          "description": "managed: mup 负责升级；self: 应用自带更新器；disabled: 永不由 mup 升级；manual: 仅提示"
        },
        "detect": {
          "type": "string",
          "description": "版本探测提示（通常为 Info.plist 的 CFBundleShortVersionString，默认即是）"
        }
      }
    },
    "uninstall": {
      "type": "object",
      "additionalProperties": false,
      "description": "remove 时删除的内容；不触碰用户数据",
      "properties": {
        "bundleIds": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "paths": {
          "type": "array",
          "items": {
            "type": "string",
            "pattern": "^[^*?]*$"
          },
          "description": "要删除的路径（支持 ~ 前缀；不支持通配符，含 * 或 ? 会被拒绝）"
        },
        "pkgReceipts": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "pkgutil 收据 ID（首版不安装 pkg，但保留字段以兼容转换结果）"
        }
      }
    },
    "purge": {
      "type": "object",
      "additionalProperties": false,
      "description": "purge 时额外清理的、Manifest 明确声明的用户数据",
      "properties": {
        "paths": {
          "type": "array",
          "items": {
            "type": "string",
            "pattern": "^[^*?]*$"
          }
        },
        "trash": {
          "type": "boolean",
          "default": true,
          "description": "true 时移入废纸篓而非直接删除"
        }
      }
    },
    "unsupported": {
      "type": "array",
      "description": "上游存在但 mup 不支持的特性；必须明确展示，禁止静默忽略",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "feature",
          "reason"
        ],
        "properties": {
          "feature": {
            "type": "string"
          },
          "reason": {
            "type": "string"
          }
        }
      }
    },
    "notes": {
      "type": "string"
    },
    "provenance": {
      "type": "object",
      "additionalProperties": false,
      "description": "转换来源元数据，仅用于追溯，不影响安装语义",
      "properties": {
        "converter": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "name": {
              "type": "string"
            },
            "version": {
              "type": "string"
            },
            "protocol": {
              "type": "integer"
            }
          }
        },
        "convertedAt": {
          "type": "string",
          "format": "date-time"
        },
        "sourceRepo": {
          "type": "string",
          "description": "转换时所在源名，如 deskflow/tap"
        }
      }
    }
  },
  "$defs": {
    "artifact": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "type",
        "format",
        "url",
        "install"
      ],
      "properties": {
        "type": {
          "enum": [
            "app",
            "pkg"
          ],
          "description": "app: 应用 Bundle；pkg: 安装器（首版不支持安装）"
        },
        "format": {
          "enum": [
            "app",
            "dmg",
            "zip",
            "tar",
            "pkg",
            "iso"
          ],
          "description": "容器格式：dmg/zip/tar/iso 可直接安装；pkg 首版不支持；app 表示裸 .app 目录（file:// 源）"
        },
        "url": {
          "type": "string",
          "format": "uri"
        },
        "sha256": {
          "type": "string",
          "pattern": "^[a-f0-9]{64}$",
          "description": "缺省表示上游未提供校验值（如 Cask 的 :no_check），此时禁止自动升级"
        },
        "size": {
          "type": "integer",
          "minimum": 0
        },
        "arch": {
          "type": "array",
          "items": {
            "enum": [
              "x86_64",
              "arm64",
              "universal"
            ]
          }
        },
        "bundleId": {
          "type": "string"
        },
        "bundleName": {
          "type": "string",
          "description": "如 Firefox.app"
        },
        "headers": {
          "type": "object",
          "additionalProperties": false,
          "description": "https 下载时随请求发送的头（t40）；file:// 忽略。发布顺序：官方源须在支持 headers 的客户端发布后再重新生成",
          "properties": {
            "user-agent": {
              "type": "string",
              "minLength": 1
            },
            "referer": {
              "type": "string",
              "minLength": 1
            }
          }
        },
        "install": {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "scope",
            "dir"
          ],
          "properties": {
            "scope": {
              "enum": [
                "user",
                "system"
              ]
            },
            "dir": {
              "type": "string",
              "description": "如 ~/Applications 或 /Applications"
            },
            "target": {
              "type": "string",
              "description": "安装后的最终名称/路径，缺省用 bundleName"
            }
          }
        }
      },
      "allOf": [
        {
          "if": {
            "properties": {
              "type": {
                "const": "app"
              }
            },
            "required": [
              "type"
            ]
          },
          "then": {
            "required": [
              "bundleName"
            ]
          }
        }
      ]
    }
  }
} as const;
