import { expect } from "vitest";
import * as jestDomMatchers from "@testing-library/jest-dom/matchers";
import "@testing-library/jest-dom/vitest";

// 显式 extend Vitest 的 `expect`（含 globals 模式下的全局 expect）。
// jest-dom 的 `/vitest` 入口在某些 vitest 2 + globals:true 组合下不会把 matcher
// 挂到全局 expect，导致 toBeInTheDocument/toHaveAttribute 等报 "Invalid Chai property"。
expect.extend(jestDomMatchers);
// 上面 import "@testing-library/jest-dom/vitest" 只为载入其类型增强（全仓测试文件的
// Assertion 拿到 toBeDisabled/toBeInTheDocument/toHaveAttribute/toHaveValue 等 matcher）。
