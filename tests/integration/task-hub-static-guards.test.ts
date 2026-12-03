import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";
import ts from "typescript";

function source(...parts: string[]): string {
  return readFileSync(resolve(process.cwd(), ...parts), "utf8");
}

function syntaxNodes<T extends ts.Node>(
  root: ts.Node,
  predicate: (node: ts.Node) => node is T,
): T[] {
  const matches: T[] = [];
  const visit = (node: ts.Node): void => {
    if (predicate(node)) matches.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return matches;
}


const projectionModules = [
  "task-registry.ts",
  "task-registry-projection.ts",
  "task-executions.ts",
  "task-latest-report.ts",
  "task-coordination-store-core.ts",
  "task-session-leases.ts",
] as const;

function registrySqlSources(): Record<string, string> {
  return Object.fromEntries(
    projectionModules.map((name) => [
      name,
      source("packages", "control-plane", "src", name),
    ]),
  );
}

type StaticValue = string | number | boolean;
type SqlScope = {
  readonly file: ts.SourceFile;
  readonly values: ReadonlyMap<string, StaticValue>;
};

// Resolve actual imports, constants and helper bodies without executing source.
// Unknown syntax or runtime values fail closed, including inside leaf helpers.
function assertParameterizedRegistry(sources: Readonly<Record<string, string>>): number {
  const modules = new Map(
    Object.entries(sources).map(([name, content]) => [
      name,
      ts.createSourceFile(name, content, ts.ScriptTarget.Latest, true),
    ]),
  );
  const active = new Set<ts.Node>();
  function unsafe(node: ts.Node): never {
    throw new Error("Non-static SQL construction: " + node.getText().slice(0, 160));
  }
  const binding = (
    name: string,
    file: ts.SourceFile,
  ): { node: ts.VariableDeclaration | ts.FunctionDeclaration; file: ts.SourceFile } => {
    for (const statement of file.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) {
        return { node: statement, file };
      }
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name) && declaration.name.text === name) {
            if (!(statement.declarationList.flags & ts.NodeFlags.Const)) unsafe(declaration);
            return { node: declaration, file };
          }
        }
      }
      if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
        const imports = statement.importClause?.namedBindings;
        if (!imports || !ts.isNamedImports(imports)) continue;
        const imported = imports.elements.find((item) => item.name.text === name);
        if (!imported) continue;
        const moduleName = statement.moduleSpecifier.text;
        const target = moduleName.startsWith("./")
          ? modules.get(moduleName.slice(2).replace(/\.js$/u, ".ts"))
          : undefined;
        if (!target) unsafe(statement);
        return binding(imported.propertyName?.text ?? imported.name.text, target);
      }
    }
    throw new Error("Non-static SQL binding: " + name);
  };
  const evaluate = (expression: ts.Expression, scope: SqlScope): StaticValue => {
    if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) {
      return expression.text;
    }
    if (ts.isNumericLiteral(expression)) return Number(expression.text);
    if (ts.isParenthesizedExpression(expression)) return evaluate(expression.expression, scope);
    if (ts.isTemplateExpression(expression)) {
      return expression.head.text + expression.templateSpans.map(
        (span) => String(evaluate(span.expression, scope)) + span.literal.text,
      ).join("");
    }
    if (ts.isIdentifier(expression)) {
      if (scope.values.has(expression.text)) return scope.values.get(expression.text)!;
      const resolved = binding(expression.text, scope.file);
      if (!ts.isVariableDeclaration(resolved.node) || !resolved.node.initializer) unsafe(expression);
      if (active.has(resolved.node)) unsafe(expression);
      active.add(resolved.node);
      try {
        return evaluate(resolved.node.initializer, { file: resolved.file, values: new Map() });
      } finally {
        active.delete(resolved.node);
      }
    }
    if (ts.isBinaryExpression(expression)) {
      const left = evaluate(expression.left, scope);
      const right = evaluate(expression.right, scope);
      if (expression.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        if (typeof left === "number" && typeof right === "number") return left + right;
        if (typeof left === "string" || typeof right === "string") return String(left) + String(right);
      }
      if (expression.operatorToken.kind === ts.SyntaxKind.GreaterThanToken &&
          typeof left === "number" && typeof right === "number") return left > right;
      unsafe(expression);
    }
    if (ts.isPropertyAccessExpression(expression) && expression.name.text === "length") {
      const value = evaluate(expression.expression, scope);
      if (typeof value === "string") return value.length;
      unsafe(expression);
    }
    if (ts.isConditionalExpression(expression)) {
      const condition = evaluate(expression.condition, scope);
      if (typeof condition !== "boolean") unsafe(expression.condition);
      return evaluate(condition ? expression.whenTrue : expression.whenFalse, scope);
    }
    if (ts.isPrefixUnaryExpression(expression) &&
        expression.operator === ts.SyntaxKind.ExclamationToken) {
      return !evaluate(expression.operand, scope);
    }
    if (ts.isCallExpression(expression)) {
      const callee = expression.expression;
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === "test" &&
          ts.isRegularExpressionLiteral(callee.expression) && expression.arguments.length === 1) {
        const value = evaluate(expression.arguments[0]!, scope);
        if (typeof value !== "string") unsafe(expression);
        const literal = callee.expression.text;
        const end = literal.lastIndexOf("/");
        return new RegExp(literal.slice(1, end), literal.slice(end + 1)).test(value);
      }
      if (!ts.isIdentifier(callee)) unsafe(expression);
      const resolved = binding(callee.text, scope.file);
      if (!ts.isFunctionDeclaration(resolved.node) || !resolved.node.body) unsafe(expression);
      const declaration = resolved.node;
      if (active.has(declaration) || expression.arguments.length > declaration.parameters.length) unsafe(expression);
      const values = new Map<string, StaticValue>();
      declaration.parameters.forEach((parameter, index) => {
        if (!ts.isIdentifier(parameter.name) || parameter.dotDotDotToken) unsafe(parameter);
        const argument = expression.arguments[index];
        if (!argument && !parameter.initializer) unsafe(parameter);
        values.set(parameter.name.text, argument
          ? evaluate(argument, scope)
          : evaluate(parameter.initializer!, { file: resolved.file, values }));
      });
      active.add(declaration);
      try {
        const value = statements(declaration.body!.statements, { file: resolved.file, values });
        if (typeof value !== "string") unsafe(expression);
        return value;
      } finally {
        active.delete(declaration);
      }
    }
    return unsafe(expression);
  };
  const statements = (nodes: readonly ts.Statement[], scope: SqlScope): StaticValue | undefined => {
    const values = new Map(scope.values);
    const current = { file: scope.file, values };
    for (const node of nodes) {
      if (ts.isVariableStatement(node) && node.declarationList.flags & ts.NodeFlags.Const) {
        for (const declaration of node.declarationList.declarations) {
          if (!ts.isIdentifier(declaration.name) || !declaration.initializer) unsafe(declaration);
          values.set(declaration.name.text, evaluate(declaration.initializer, current));
        }
      } else if (ts.isReturnStatement(node) && node.expression) {
        return evaluate(node.expression, current);
      } else if (ts.isIfStatement(node)) {
        const condition = evaluate(node.expression, current);
        if (typeof condition !== "boolean") unsafe(node.expression);
        const branch = condition ? node.thenStatement : node.elseStatement;
        if (branch) {
          const value = statements(ts.isBlock(branch) ? branch.statements : [branch], current);
          if (value !== undefined) return value;
        }
      } else {
        unsafe(node);
      }
    }
    return undefined;
  };
  const registry = modules.get("task-registry.ts");
  if (!registry) throw new Error("Missing registry SQL source");
  let count = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "prepare") {
      if (node.arguments.length !== 1) unsafe(node);
      const sql = node.arguments[0]!;
      if (ts.isTemplateExpression(sql)) {
        for (const span of sql.templateSpans) {
          const call = span.expression;
          if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression) ||
              call.expression.text !== "taskRegistryProjection" || call.arguments.length !== 1 ||
              !ts.isStringLiteral(call.arguments[0]!) || call.arguments[0]!.text !== "t") unsafe(call);
        }
      } else if (!ts.isStringLiteral(sql) && !ts.isNoSubstitutionTemplateLiteral(sql)) {
        unsafe(sql);
      }
      evaluate(sql, { file: registry, values: new Map() });
      count += 1;
    }
    ts.forEachChild(node, visit);
  };
  visit(registry);
  return count;
}

// Renderer behavior is exercised through the actual V2 React components and
// isolated native acceptance. These guards retain protocol and trust boundaries.
describe("task and Agent hub protocol security guards", () => {
  it("keeps every task-registry SQL statement parameterized", () => {
    const registry = source(
      "packages",
      "control-plane",
      "src",
      "task-registry.ts",
    );
    // Each inserted projection must be statically constructed all the way down
    // to its leaf helpers; runtime task/session/message values remain bound.
    expect(assertParameterizedRegistry(registrySqlSources())).toBeGreaterThan(10);
    expect(registry).toContain('createHash("sha256")');
    expect(registry).toContain("#assertPrincipalCanMutate");
    expect(registry).toContain("taskForPrincipalWorkspace");
    expect(registry).toContain("snapshotForPrincipal");
    expect(
      source("packages", "control-plane", "src", "task-registry-model.ts"),
    ).toContain("realpathSync");
    expect(registry).toContain("MAX_TOTAL_TASKS");
  });


  it.each([
    ["dynamic registry alias", "task-registry.ts",
      'taskRegistryProjection("t")', "taskRegistryProjection(taskId)"],
    ["shared projection runtime value", "task-registry-projection.ts",
      "const latestReport = taskLatestReportProjection(taskAlias);", "const latestReport = taskId;"],
    ["leaf preview runtime content", "task-latest-report.ts",
      "TASK_LATEST_REPORT_PREVIEW_LIMIT + 1", "request.content"],
    ["coordination runtime timestamp", "task-coordination-store-core.ts",
      'const now = "?";', "const now = currentTimestamp;"],
    ["lease mutable constant", "task-session-leases.ts",
      "export const TASK_SESSION_LEASE_TABLE =", "export let TASK_SESSION_LEASE_TABLE ="],
    ["unreviewed imported projection", "task-registry-projection.ts",
      '"./task-latest-report.js"', '"./unreviewed-projection.js"'],
  ])("rejects %s in the SQL projection dependency graph", (_label, name, before, after) => {
    const sources = registrySqlSources();
    expect(sources[name!]).toContain(before!);
    sources[name!] = sources[name!]!.replaceAll(before!, after!);
    expect(() => assertParameterizedRegistry(sources)).toThrow(/Non-static SQL/u);
  });

  it("does not let a remote Agent forge local system conversation messages", () => {
    const tools = source("packages", "control-plane", "src", "task-tools.ts");
    const contract = source(
      "packages",
      "control-plane-contract",
      "src",
      "tasks.ts",
    );
    expect(tools).toContain('"assistant",');
    expect(tools).not.toContain('["assistant", "system"]');
    expect(tools).not.toContain('z.literal("system")');
    expect(contract).not.toContain("readonly role?:");
  });

  it("keeps the first-party task protocol wired through every desktop boundary", () => {
    const apiFiles = [
      ["packages", "control-plane-contract", "src", "api.ts"],
      ["apps", "desktop", "src", "task-ipc.ts"],
      ["apps", "desktop", "src", "preload.ts"],
      ["apps", "desktop-tauri", "src", "bridge.ts"],
    ] as const;
    for (const parts of apiFiles) {
      const contents = source(...parts);
      expect(contents, parts.join("/")).toContain("getTaskWorkspace");
      expect(contents, parts.join("/")).toContain("getTaskDetail");
      expect(contents, parts.join("/")).toContain("getTaskCoordinationInbox");
      expect(contents, parts.join("/")).toContain("sendTaskUserMessage");
    }
    const main = ts.createSourceFile("main.ts", source("apps", "desktop", "src", "main.ts"), ts.ScriptTarget.Latest, true);
    const registrations = syntaxNodes(main, ts.isCallExpression).filter(node => node.expression.getText() === "registerTaskIpc");
    expect(registrations).toHaveLength(1);
    expect(registrations[0]!.arguments.map(node => node.getText().replace(/\s/gu, ""))).toEqual([
      "controller", "event=>{taskWindows.context(event);}",
      "(event,taskId,action)=>taskWindows.withAttachmentSender(event,taskId,action)",
      "(event,taskId)=>taskWindows.assertTaskSender(event,taskId)",
    ]);
    const windows = ts.createSourceFile("electron-task-windows.ts",
      source("apps", "desktop", "src", "electron-task-windows.ts"), ts.ScriptTarget.Latest, true);
    const methods = syntaxNodes(windows, ts.isMethodDeclaration);
    const trusted = methods.find(node => node.name.getText() === "context")!.body!.getText().replace(/\s/gu, "");
    expect(trusted).toContain("constwindow=BrowserWindow.fromWebContents(event.sender);");
    expect(trusted).toContain("if(window===null||window.isDestroyed()||event.senderFrame!==event.sender.mainFrame||event.senderFrame.url!==this.options.rendererUrl)thrownewError(");
    expect(trusted).toContain('if(window===this.options.mainWindow())return{kind:"main"};');
    expect(trusted).toContain('if(entry.window===window)return{kind:"task",taskId:entry.taskId};');
    expect(trusted).toContain('thrownewError("TheTaskwindowisnotregistered.");');
    const scope = methods.find(node => node.name.getText() === "assertTaskSender")!.body!.getText().replace(/\s/gu, "");
    expect(scope).toContain("constcontext=this.context(event);");
    expect(scope).toContain('if(context.kind==="task"&&taskId!==null&&taskId!==context.taskId){thrownewError(');
    const ipc = ts.createSourceFile("task-ipc.ts", source("apps", "desktop", "src", "task-ipc.ts"), ts.ScriptTarget.Latest, true);
    const handles = syntaxNodes(ipc, ts.isCallExpression).filter(node => node.expression.getText() === "ipcMain.handle");
    const expectedScopes = ["null", "selected", "selected", "taskId(id)", "taskId(input.taskId)", undefined, undefined, "taskId(id)", "taskId(id)", "taskId(id)"];
    expect(handles).toHaveLength(expectedScopes.length);
    handles.forEach((handle, index) => {
      const callback = handle.arguments[1]!;
      if (!ts.isArrowFunction(callback) || !ts.isBlock(callback.body)) throw new Error("Missing Task IPC handler");
      expect(callback.body.statements[0]?.getText()).toBe("assertTrustedSender(event);");
      const guard = syntaxNodes(callback.body, ts.isCallExpression).find(node => node.expression.getText() === "assertTaskScope");
      expect(guard?.arguments.map(node => node.getText())).toEqual(["event", ...(expectedScopes[index] === undefined ? [] : [expectedScopes[index]])]);
      const operation = syntaxNodes(callback.body, ts.isCallExpression).find(node => node.expression.getText().startsWith("controller"));
      expect(guard!.getStart()).toBeLessThan(operation!.getStart());
    });

    const protocolFiles = [
      ["packages", "control-plane-contract", "src", "protocol.ts"],
      ["apps", "runtime-host", "src", "main.ts"],
      ["apps", "desktop", "src", "runtime-host-client.ts"],
      ["apps", "desktop-tauri", "src", "bridge.ts"],
      ["apps", "desktop-tauri", "src-tauri", "src", "runtime_host.rs"],
    ] as const;
    for (const parts of protocolFiles) {
      const contents = source(...parts);
      expect(contents, parts.join("/")).toContain("tasks.snapshot");
      expect(contents, parts.join("/")).toContain("tasks.get");
      expect(contents, parts.join("/")).toContain(
        "tasks.coordination.operator-inbox",
      );
      expect(contents, parts.join("/")).toContain("tasks.message.user");
    }
  });

  it("keeps the Tauri Runtime Host control whitelist synchronized with the shared protocol", () => {
    const protocol = source(
      "packages",
      "control-plane-contract",
      "src",
      "protocol.ts",
    );
    const rustHost = source(
      "apps",
      "desktop-tauri",
      "src-tauri",
      "src",
      "runtime_host.rs",
    );
    const protocolBlock = protocol.match(
      /export const CONTROL_REQUEST_METHODS = \[(?<body>[\s\S]*?)\] as const;/u,
    )?.groups?.body;
    const rustBlock = rustHost.match(
      /const CONTROL_METHODS: &\[&str\] = &\[(?<body>[\s\S]*?)\];/u,
    )?.groups?.body;
    expect(protocolBlock).toBeDefined();
    expect(rustBlock).toBeDefined();
    const methods = (block: string | undefined): string[] =>
      [...(block ?? "").matchAll(/"(?<method>[a-z0-9.-]+)"/gu)]
        .map((match) => match.groups?.method)
        .filter((method): method is string => method !== undefined);
    expect(methods(rustBlock).sort()).toEqual(methods(protocolBlock).sort());
  });

  it("separates explicit principal inbox reads from session-scoped automatic delivery", () => {
    const tools = source("packages", "control-plane", "src", "task-tools.ts");
    const registry = source(
      "packages",
      "control-plane",
      "src",
      "task-registry.ts",
    );
    const gateway = source("apps", "gateway", "src", "app.ts");
    const controller = source(
      "packages",
      "control-plane",
      "src",
      "controller.ts",
    );
    expect(tools).toContain('name: "tasks.inbox"');
    expect(tools).toContain("before a final response");
    expect(registry).toContain("inboxForPrincipal");
    expect(source("packages", "control-plane", "src", "task-operator-inbox.ts")).toContain("WHERE t.principal_id = ?");
    expect(registry).toContain("projectWithinWorkspace");
    expect(gateway).toContain("SOVEREIGN_TASK_INBOX");
    const completion = source("apps", "gateway", "src", "mcp-tool-completion.ts");
    const gatewaySyntax = ts.createSourceFile("app.ts", gateway, ts.ScriptTarget.Latest, true);
    const completionSyntax = ts.createSourceFile("mcp-tool-completion.ts", completion, ts.ScriptTarget.Latest, true);
    const renderingSyntax = ts.createSourceFile("mcp-response-budget.ts",
      source("apps", "gateway", "src", "mcp-response-budget.ts"), ts.ScriptTarget.Latest, true);
    const completionImport = gatewaySyntax.statements.filter(ts.isImportDeclaration).find(
      (node) => ts.isStringLiteral(node.moduleSpecifier) &&
        node.moduleSpecifier.text === "./mcp-tool-completion.js",
    );
    expect(completionImport?.importClause?.isTypeOnly).toBe(false);
    const bindings = completionImport?.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) throw new Error("Missing completion import");
    const factoryImport = bindings.elements.find(
      (node) => (node.propertyName ?? node.name).text === "createMcpToolCompletion",
    );
    expect(factoryImport?.isTypeOnly).toBe(false);
    const factoryBinding = syntaxNodes(gatewaySyntax, ts.isVariableDeclaration).find(
      (node) => node.initializer && ts.isCallExpression(node.initializer) &&
        ts.isIdentifier(node.initializer.expression) &&
        node.initializer.expression.text === factoryImport!.name.text,
    );
    if (!factoryBinding?.initializer || !ts.isCallExpression(factoryBinding.initializer)) {
      throw new Error("Missing completion factory binding");
    }
    expect(factoryBinding.initializer.arguments.map((node) => node.getText())).toEqual([
      "catalog", "principal", "onTaskCoordinationInbox", "onTaskOperatorInbox",
    ]);
    const completionReturns = syntaxNodes(gatewaySyntax, ts.isReturnStatement).flatMap((node) => {
      const expression = node.expression;
      const call = expression && ts.isAwaitExpression(expression) ? expression.expression : expression;
      return call && ts.isCallExpression(call) && ts.isIdentifier(call.expression) &&
        call.expression.text === factoryBinding.name.getText() ? [call] : [];
    });
    // Both success and error replies must use the imported completion path.
    expect(completionReturns.map((call) => call.arguments.map((node) => node.getText()))).toEqual([
      ["request.params.name", "sessionId", "presented.result", "presented.images", "false", "signal", "request.params.arguments"],
      ["request.params.name", "sessionId", "errorResult", "[]", "true", "signal", "request.params.arguments"],
    ]);
    const complete = completionSyntax.statements.filter(ts.isFunctionDeclaration).find(
      (node) => node.name?.text === "createMcpToolCompletion",
    );
    expect(complete).toBeDefined();
    const completionCalls = syntaxNodes(complete!, ts.isCallExpression);
    expect(completionCalls.filter((node) => node.expression.getText() === "operatorInbox")
      .map((node) => node.arguments.map((argument) => argument.getText()))).toEqual([
        ["operatorProvider", "principal", "toolName", "sessionId", "operatorAvailable",
          "limits === undefined ? undefined : inbox => withinResponseBudget(render(inbox), limits, reserve)"],
      ]);
    const renderingImport = completionSyntax.statements.filter(ts.isImportDeclaration).find(
      (node) => ts.isStringLiteral(node.moduleSpecifier) &&
        node.moduleSpecifier.text === "./mcp-response-budget.js",
    );
    expect(renderingImport?.importClause?.isTypeOnly).toBe(false);
    const renderingBindings = renderingImport?.importClause?.namedBindings;
    if (!renderingBindings || !ts.isNamedImports(renderingBindings)) throw new Error("Missing result renderer import");
    const rendererImport = renderingBindings.elements.find(
      (node) => (node.propertyName ?? node.name).text === "renderMcpToolResult",
    );
    expect(rendererImport?.isTypeOnly).toBe(false);
    expect(completionCalls.filter((node) => node.expression.getText() === rendererImport!.name.text)
      .map((node) => node.arguments.map((argument) => argument.getText()))).toEqual([
        ["result", "operator", "coordination", "images", "isError", "limits"],
      ]);
    const renderResult = renderingSyntax.statements.filter(ts.isFunctionDeclaration).find(
      (node) => node.name?.text === "renderMcpToolResult",
    );
    expect(renderResult).toBeDefined();
    expect(syntaxNodes(renderResult!, ts.isCallExpression).filter((node) => node.expression.getText() === "structuredToolResult")
      .map((node) => node.arguments.map((argument) => argument.getText()))).toEqual([["primary"]]);
    const properties = syntaxNodes(renderResult!, ts.isPropertyAssignment);
    const structured = properties.find((node) => node.name.getText() === "structuredContent");
    const content = properties.find((node) => node.name.getText() === "content");
    expect(structured).toBeDefined();
    expect(content).toBeDefined();
    expect(syntaxNodes(structured!.initializer, ts.isPropertyAssignment).find(
      (node) => node.name.getText() === "operatorInbox",
    )?.initializer.getText()).toBe("operator.value");
    expect(syntaxNodes(structured!.initializer, ts.isSpreadAssignment).some(
      (node) => node.expression.getText() === "structuredToolResult(primary)",
    )).toBe(true);
    expect(syntaxNodes(content!.initializer, ts.isPropertyAccessExpression).some(
      (node) => node.getText() === "operator.notice",
    )).toBe(true);
    const operator = completionSyntax.statements.filter(ts.isFunctionDeclaration).find(
      (node) => node.name?.text === "operatorInbox",
    );
    expect(operator).toBeDefined();
    expect(syntaxNodes(operator!, ts.isCallExpression).filter(
      (node) => node.expression.getText() === "catalog.invoke",
    )).toHaveLength(0);
    expect(syntaxNodes(operator!, ts.isCallExpression).filter(
      (node) => node.expression.getText() === "provider",
    ).map((node) => node.arguments.map((argument) => argument.getText().replace(/\s/gu, "")))).toEqual([
      ["{principalId:principal.id,sessionId,messageLimit:20," +
        "...(fits===undefined?{}:{fits:(value:unknown)=>{" +
        "if(record(value)&&value.totalPendingUserMessageCount===0)returntrue;" +
        "constnotice=operatorNotice(value);returnnotice!==undefined&&fits(notice);}}),}"],
    ]);
    expect(syntaxNodes(operator!, ts.isCallExpression).filter(
      (node) => node.expression.getText() === "operatorNotice",
    ).map((node) => node.arguments.map((argument) => argument.getText()))).toEqual([["value"], ["inbox"]]);
    const notice = completionSyntax.statements.filter(ts.isFunctionDeclaration).find(
      (node) => node.name?.text === "operatorNotice",
    );
    expect(notice).toBeDefined();
    expect(syntaxNodes(notice!, ts.isStringLiteral).some(
      (node) => node.text === "SOVEREIGN_TASK_INBOX",
    )).toBe(true);
    expect(syntaxNodes(notice!, ts.isCallExpression).some(
      (node) => node.expression.getText() === "JSON.parse" &&
        node.arguments[0]?.getText() === "serialized",
    )).toBe(true);
    expect(gateway).toContain("Use tasks.inbox to explicitly review all tasks");
    expect(gateway).toContain(
      "acknowledge their latest delivered sequence with tasks.heartbeat",
    );
    const integration = source(
      "packages",
      "control-plane",
      "src",
      "task-gateway-integration.ts",
    );
    expect(controller).toContain("createTaskGatewayToolDefinitions(");
    expect(controller).toContain("createTaskGatewaySessionCallbacks(");
    expect(integration).toContain("onTaskOperatorInbox: (request) => registry.inboxForSession(");
    expect(integration).toContain("...createTaskTools(");
  });
});
