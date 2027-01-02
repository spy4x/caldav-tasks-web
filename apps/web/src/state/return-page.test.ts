import { expect, test } from "vitest"
import { forgetPages, pageBeforeSearch, pageBeforeTask, rememberPage } from "./return-page.ts"

test("only an address inside the app is remembered, query included", () => {
  forgetPages()
  rememberPage(`/lists/daily?done=today`)
  for (const foreign of [`//evil.example/x`, `https://evil.example/`, `/\\evil.example`]) {
    rememberPage(foreign)
  }
  expect(pageBeforeTask()).toBe(`/lists/daily?done=today`)
  expect(pageBeforeSearch()).toBe(`/lists/daily?done=today`)
})
