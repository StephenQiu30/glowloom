import { createRequire } from "node:module";
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const apiSyntaxRules = [
  {
    selector:
      "ImportDeclaration[source.value='axios'], ImportDeclaration[source.value='@/lib/request'] > ImportDefaultSpecifier, ImportDeclaration[source.value='@/lib/request'] > ImportNamespaceSpecifier",
    message: "Axios 只能用于 src/lib/request.ts；业务请求必须调用生成的 API。",
  },
  {
    selector: "ImportSpecifier[imported.name='request']",
    message: "业务接口必须从 @/api 导入生成函数，禁止手写请求。",
  },
  {
    selector:
      "CallExpression[callee.name='fetch'], CallExpression[callee.property.name='fetch'], NewExpression[callee.name='XMLHttpRequest']",
    message: "业务接口必须使用 Swagger 生成的 @/api 客户端。",
  },
];
const catalogOrApiBarrel = String.raw`/(^|\u002f)api(\u002f(index|models)(\.ts)?)?\u002f?$/`;
const projectCatalogRule = {
  selector: [
    ...[
      "ImportDeclaration",
      "ExportNamedDeclaration",
      "ExportAllDeclaration",
      "ImportExpression",
    ].map((node) => `${node}[source.value=${catalogOrApiBarrel}]`),
    `ImportExpression > TemplateLiteral[expressions.length=0] > TemplateElement[value.cooked=${catalogOrApiBarrel}]`,
  ].join(", "),
  message:
    "项目模型目录使用 src/lib/project-model-catalog.ts。其他接口直接导入生成的业务模块。",
};

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // Jest loads mocked modules after their fixture registration.
    files: [
      "jest.config.cjs",
      "tests/browser-environment.cjs",
      "tests/setup.ts",
      "tests/unit/**/*.{ts,tsx}",
    ],
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
  {
    settings: {
      react: {
        version: createRequire(import.meta.url)("react/package.json").version,
      },
      next: { rootDir: import.meta.dirname },
    },
  },
  {
    files: ["src/components/**/*.{ts,tsx}"],
    ignores: [
      "src/components/feedback/notification.ts",
      "src/components/feedback/toaster.tsx",
      "src/components/ui/sonner.tsx",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "sonner",
              importNames: ["toast", "Toaster"],
              message:
                "消息通知使用统一的 feedback/notification 与根级共享 Toaster。",
            },
          ],
          patterns: [
            {
              group: ["@/app/**", "**/app/**"],
              message: "复用组件不得反向导入路由页面或页面私有组件。",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/app/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "sonner",
              importNames: ["toast", "Toaster"],
              message:
                "消息通知使用统一的 feedback/notification 与根级共享 Toaster。",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/app/api/**", "src/lib/request.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...apiSyntaxRules, projectCatalogRule],
    },
  },
  {
    files: ["src/lib/project-model-catalog.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...apiSyntaxRules],
    },
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/app/api/**", "src/lib/request.ts", "src/components/ui/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...apiSyntaxRules,
        projectCatalogRule,
        {
          selector:
            "JSXOpeningElement[name.type='JSXIdentifier'][name.name=/^(button|input|select|option|optgroup|textarea|label|fieldset|legend|details|summary|table|thead|tbody|tfoot|tr|th|td|caption|hr|progress|meter)$/]",
          message:
            "业务界面的交互控件必须使用官方 shadcn/ui 组件；form、main 等语义容器可以保留。",
        },
        {
          selector:
            "JSXAttribute[name.name='role'][value.value=/^(listbox|option|menu|menuitem|tab|tablist|combobox|checkbox|switch|dialog)$/]",
          message: "使用官方组件提供的交互语义，不在业务页面手写 ARIA 控件。",
        },
      ],
    },
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/components/ui/**", "**/rich-text-content.tsx"],
    rules: {
      "react/forbid-elements": [
        "error",
        {
          forbid: [
            "p",
            "h1",
            "h2",
            "h3",
            "h4",
            "h5",
            "h6",
            "blockquote",
            "pre",
            "code",
            "small",
            "strong",
            "em",
          ].map((element) => ({
            element,
            message:
              "文字使用 Typeset 或对应的 shadcn、assistant-ui 组件。富文档由内容渲染器生成语义节点。",
          })),
        },
      ],
    },
  },
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "src/api/**",
  ]),
]);
