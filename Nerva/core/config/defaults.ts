/**
 * Default configuration values
 */

import type { NervaConfig } from "./types.js";

/**
 * Get default configuration
 */
export function getDefaults(): NervaConfig {
  return {
    models: {
      models: [
        {
          name: "gemma4",
          type: "local",
          provider: "ollama",
          modelId: "gemma4",
          contextSize: 128000,
          enabled: true,
        },
        {
          name: "gpt-4",
          type: "cloud",
          provider: "openai",
          modelId: "gpt-4-turbo-preview",
          contextSize: 128000,
          costPerToken: 0.00003,
          enabled: true,
        },
      ],
      default: {
        local: "gemma4",
        cloud: "gpt-4",
      },
      fallback: {
        enabled: true,
        timeoutMs: 5000,
        qualityThreshold: 0.8,
      },
    },

    tools: {
      tools: {
        fs: {
          enabled: true,
          description: "Filesystem operations",
        },
        web: {
          enabled: true,
          description: "HTTP requests and web search",
          searchProvider: "duckduckgo",
        },
        process: {
          enabled: true,
          description: "Execute system commands",
        },
      },
    },

    policies: {
      approvals: { mode: "ask" },

      filesystem: {
        allowRoots: ["./workspace", "./scratch"],
        readRoots: ["."],
        denyPatterns: [
          ".*",
          "**/node_modules/**",
          "*.pem",
          "*.key",
          "*.pfx",
          "*.p12",
          "id_rsa*",
          "id_ed25519*",
          "secrets.*",
        ],
        denyPaths: ["/etc", "/usr", "/System", "/Windows"],
        maxFileSize: 10 * 1024 * 1024, // 10 MB
        maxReadFiles: 100,
      },

      network: {
        allowedHosts: ["*"],
        blockedHosts: ["localhost", "127.0.0.1", "0.0.0.0"],
        rateLimit: {
          requests: 10,
          windowSeconds: 60,
        },
        timeoutSeconds: 30,
        maxResponseSize: 10 * 1024 * 1024, // 10 MB
      },

      commands: {
        whitelist: ["git", "npm", "pnpm", "node", "python", "python3", "cat", "ls", "grep"],
        blacklist: ["rm", "sudo", "su", "chmod", "chown", "dd"],
        timeoutSeconds: 30,
        maxOutputSize: 1024 * 1024, // 1 MB
        maxConcurrent: 5,
      },

      git: {
        allowPush: false,
        allowForcePush: false,
        allowedRemotes: ["origin"],
        maxLogCount: 100,
      },

      docker: {
        allowStart: true,
        allowStop: true,
        allowBuild: false,
        allowExec: false,
        allowRemove: false,
        maxLogLines: 500,
      },

      database: {
        allowedDatabases: ["./workspace/*.db", "./scratch/*.db"],
        readOnly: true,
        allowWrite: false,
        maxRows: 1000,
        blockedOperations: ["DROP", "TRUNCATE", "ALTER"],
        maxQueryTimeSeconds: 10,
      },

      ssh: {
        allowedHosts: [],
        blockedCommands: ["rm -rf", "dd", "mkfs", "fdisk"],
        timeoutSeconds: 30,
        allowUpload: false,
        allowDownload: true,
        maxTransferSize: 50 * 1024 * 1024,
      },

      email: {
        allowSend: false,
        allowedRecipients: [],
        blockedRecipients: [],
        maxAttachmentSize: 10 * 1024 * 1024,
        requireConfirmation: true,
      },

      calendar: {
        allowCreate: true,
        allowDelete: false,
        allowUpdate: true,
        maxEventsFetch: 50,
        defaultCalendar: "primary",
      },

      clipboard: {
        allowRead: true,
        allowWrite: true,
        maxContentSize: 1024 * 1024,
      },

      image: {
        model: "llava:7b",
        maxImageSize: 20 * 1024 * 1024,
        supportedFormats: ["jpg", "jpeg", "png", "gif", "webp", "bmp"],
      },

      audio: {
        transcriptionModel: "whisper",
        ttsEnabled: false,
        maxAudioSize: 25 * 1024 * 1024,
        supportedFormats: ["mp3", "wav", "ogg", "m4a", "flac"],
      },

      screenshot: {
        allowCapture: true,
        outputDirectory: "./scratch",
        maxCapturesPerMinute: 10,
      },

      llm: {
        maxTokensPerRequest: 4096,
        maxCostPerRequest: 1.0,
        maxCostPerHour: 10.0,
        maxRequestsPerMinute: 60,
        enableContentFilter: false,
        blockedTopics: [],
      },

      audit: {
        logToolCalls: true,
        logLlmCalls: true,
        redactSecrets: true,
        secretPatterns: ["api[_-]?key", "password", "token", "secret"],
        retentionDays: 30,
      },
    },
  };
}

/**
 * Merge user config with defaults (deep merge)
 */
export function mergeWithDefaults(
  userConfig: Partial<NervaConfig>
): NervaConfig {
  const defaults = getDefaults();

  return {
    models: {
      ...defaults.models,
      ...userConfig.models,
      default: {
        ...defaults.models.default,
        ...userConfig.models?.default,
      },
      fallback: {
        ...defaults.models.fallback,
        ...userConfig.models?.fallback,
      },
    },
    tools: {
      tools: {
        ...defaults.tools.tools,
        ...userConfig.tools?.tools,
      },
    },
    policies: {
      approvals: {
        ...defaults.policies.approvals,
        ...userConfig.policies?.approvals,
      },
      filesystem: {
        ...defaults.policies.filesystem,
        ...userConfig.policies?.filesystem,
      },
      network: {
        ...defaults.policies.network,
        ...userConfig.policies?.network,
        rateLimit: {
          ...defaults.policies.network.rateLimit,
          ...userConfig.policies?.network?.rateLimit,
        },
      },
      commands: {
        ...defaults.policies.commands,
        ...userConfig.policies?.commands,
      },
      git: {
        ...defaults.policies.git,
        ...userConfig.policies?.git,
      },
      docker: {
        ...defaults.policies.docker,
        ...userConfig.policies?.docker,
      },
      database: {
        ...defaults.policies.database,
        ...userConfig.policies?.database,
      },
      ssh: {
        ...defaults.policies.ssh,
        ...userConfig.policies?.ssh,
      },
      email: {
        ...defaults.policies.email,
        ...userConfig.policies?.email,
      },
      calendar: {
        ...defaults.policies.calendar,
        ...userConfig.policies?.calendar,
      },
      clipboard: {
        ...defaults.policies.clipboard,
        ...userConfig.policies?.clipboard,
      },
      image: {
        ...defaults.policies.image,
        ...userConfig.policies?.image,
      },
      audio: {
        ...defaults.policies.audio,
        ...userConfig.policies?.audio,
      },
      screenshot: {
        ...defaults.policies.screenshot,
        ...userConfig.policies?.screenshot,
      },
      llm: {
        ...defaults.policies.llm,
        ...userConfig.policies?.llm,
      },
      audit: {
        ...defaults.policies.audit,
        ...userConfig.policies?.audit,
      },
    },
  };
}

