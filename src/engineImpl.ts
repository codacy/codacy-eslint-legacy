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

  const [engine, eslintResults] = executeStubbingMissingPlugins(options, filesToAnalyze)

  debugRun(() => {
    files.forEach(file => {
      const configUsedOnSpecificFile = engine.getConfigForFile(file)

      debugJson(configUsedOnSpecificFile, v => `[codacy] eslint config used for file="${file}":\n${v}`)
    })
  })

  const issues = convertResults(eslintResults)
  return issues.map((r) => r.relativeTo(srcDirPath))
}

export function executeStubbingMissingPlugins(
  options: CLIEngine.Options,
  files: string[]
): [CLIEngine, CLIEngine.LintReport] {
  const stubbedPlugins: Record<string, unknown> = {}
  for (;;) {
    const engine = new CLIEngine(options)
    Object.entries(stubbedPlugins).forEach(([name, plugin]) => engine.addPlugin(name, plugin))
    try {
      return [engine, engine.executeOnFiles(files)]
    } catch (error) {
      const missingPlugin = missingPluginOf(error)
      if (options.useEslintrc === false || !missingPlugin || stubbedPlugins[missingPlugin]) throw error

      console.error(`[codacy]: plugin "${missingPlugin}" is not available, linting without it`)
      stubbedPlugins[missingPlugin] = {
        rules: {},
        configs: new Proxy({}, { get: () => ({}) })
      }
    }
  }
}

interface PluginLoadError {
  message?: string
  messageTemplate?: string
  messageData?: { pluginName?: string }
}

function missingPluginOf(error: unknown): string | undefined {
  const { message, messageTemplate, messageData } = (error ?? {}) as PluginLoadError
  if (messageTemplate === "plugin-missing") return messageData?.pluginName
  return /^Failed to load plugin '([^']+)' declared in /.exec(message ?? "")?.[1]
}
