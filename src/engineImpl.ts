import { Codacyrc, Engine, ToolResult } from "codacy-seed"
import { CLIEngine, Linter } from "eslint"
import { pathExists } from "fs-extra"

import { configCreator } from "./configCreator"
import { convertResults } from "./convertResults"
import {debug, debugEach, debugJson, debugRun, debugWhen} from "./logging"

export const engineImpl: Engine = async function (
  codacyrc?: Codacyrc
): Promise<ToolResult[]> {
  const srcDirPath = "/src"
  const tsconfigFile = "./tsconfig.json"

  const [options, files] = await configCreator(
    codacyrc,
    (await pathExists(tsconfigFile)) ? tsconfigFile : undefined
  )

  debug("[codacy]: calculated the following eslint config:")
  debugJson(options, o => `[codacy]: ${o}`)
  debug("[codacy]: read the following files to process from .codacyrc:")
  debug(`[codacy]: # files to process: ${files.length}`)
  debugEach(files, file => `[codacy]  |- filename: ${file}`)

  options.resolvePluginsRelativeTo = "/"
  options.cwd = srcDirPath

  const filesToAnalyze = files.length > 0 ? files : ["/src/**"]
  debugWhen(!(files.length > 0), `[codacy]: decided to run tool for all files under /src`)

  const [engine, eslintResults] = executeHandlingPluginFailures(options, filesToAnalyze)

  debugRun(() => {
    files.forEach(file => {
      const configUsedOnSpecificFile = engine.getConfigForFile(file)

      debugJson(configUsedOnSpecificFile, v => `[codacy] eslint config used for file="${file}":\n${v}`)
    })
  })

  const issues = convertResults(eslintResults)
  return issues.map((r) => r.relativeTo(srcDirPath))
}

export function executeHandlingPluginFailures(
  options: CLIEngine.Options,
  files: string[]
): [CLIEngine, CLIEngine.LintReport] {
  const replacedPlugins: Record<string, unknown> = {}
  for (;;) {
    const engine = new CLIEngine(options)
    Object.entries(replacedPlugins).forEach(([name, plugin]) => engine.addPlugin(name, plugin))
    try {
      return [engine, engine.executeOnFiles(files)]
    } catch (error) {
      const failedPlugin = failedPluginOf(error)
      if (!failedPlugin || replacedPlugins[failedPlugin]) throw error

      const plugin = requireOutsideRepository(failedPlugin, options)
      if (plugin) {
        console.error(`[codacy]: plugin "${failedPlugin}" failed to load from the repository, loaded it from outside`)
        replacedPlugins[failedPlugin] = plugin
        continue
      }

      if (options.useEslintrc === false) throw error

      console.error(`[codacy]: plugin "${failedPlugin}" is not available, linting without it`)
      replacedPlugins[failedPlugin] = {
        rules: {},
        configs: new Proxy({}, { get: () => ({}) })
      }
    }
  }
}

function requireOutsideRepository(plugin: string, options: CLIEngine.Options): unknown {
  const cwd = process.cwd()
  try {
    const pluginPath = require.resolve(pluginPackageName(plugin), {
      paths: [options.resolvePluginsRelativeTo ?? options.cwd ?? cwd]
    })
    process.chdir("/")
    return require(pluginPath)
  } catch {
    return undefined
  } finally {
    process.chdir(cwd)
  }
}

function pluginPackageName(plugin: string): string {
  const [scope, name] = plugin.startsWith("@") ? plugin.split("/") : [undefined, plugin]
  if (scope && !name) return `${scope}/eslint-plugin`
  const packageName = name.startsWith("eslint-plugin") ? name : `eslint-plugin-${name}`
  return scope ? `${scope}/${packageName}` : packageName
}

interface PluginLoadError {
  message?: string
  messageTemplate?: string
  messageData?: { pluginName?: string }
}

function failedPluginOf(error: unknown): string | undefined {
  const { message, messageTemplate, messageData } = (error ?? {}) as PluginLoadError
  if (messageTemplate === "plugin-missing") return messageData?.pluginName
  return /^Failed to load plugin '([^']+)' declared in /.exec(message ?? "")?.[1]
}
