# AI 绘画提示词超市

**不包含** `tag.sqlite` (来自https://github.com/ffdkj/ffdkj-Danbooru\_Tag-Chinese-English-Translation-Table) 数据库文件。构建前请将 `tag.sqlite` 放置在项目根目录：

```sh
npm install
npm run build      # 生成单文件离线产物 ai-prompt-supermarket.html
npm run check      # 校验产物与源码/数据逐字符一致、编解码无损及脚本语法
npm run stats      # 打印 tag.sqlite 统计信息
npm run typecheck  # TypeScript 严格类型检查
```

> 读取 `tag.sqlite` 优先使用 Node 22.13+ 内置 `node:sqlite`；若在旧版 Node 环境下运行，构建脚本会自动降级调用系统 `python3` 的标准库 `sqlite3` 读取。
