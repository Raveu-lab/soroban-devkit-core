import { readFileSync } from "fs";
import { join } from "path";

describe(".vscode/extensions.json", () => {
  it("recommends the ESLint and Prettier extensions", () => {
    const extensionsPath = join(
      __dirname,
      "..",
      ".vscode",
      "extensions.json"
    );
    const parsed = JSON.parse(readFileSync(extensionsPath, "utf8")) as {
      recommendations?: string[];
    };

    expect(parsed.recommendations).toEqual(
      expect.arrayContaining([
        "dbaeumer.vscode-eslint",
        "esbenp.prettier-vscode",
      ])
    );
  });
});
