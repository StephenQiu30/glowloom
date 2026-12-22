import { render } from "@testing-library/react";
import { modelBrand, ProviderLogo } from "@/components/providers/provider-logo";
import { providerLabel } from "@/components/providers/provider-label";

import { describe, expect, it } from "@jest/globals";

describe("ProviderLogo", () => {
  it("区分模型厂商和聚合渠道，未知型号使用接入方图标", () => {
    expect(modelBrand("deepseek/flash", "openrouter")).toBe("deepseek");
    expect(modelBrand("google/gemini", "vercel")).toBe("gemini");
    expect(modelBrand("volcengine/seedance")).toBe("volcengine_ark");
    expect(modelBrand("custom/model", "compatible")).toBe("compatible");
    expect(modelBrand("openai-compatible")).toBeUndefined();
  });
  it("火山引擎各服务及即梦均映射对应标识，无一回退为地球网格", () => {
    const checks: [string, string][] = [
      ["volcengine_ark", "/brand/providers/volcengine.svg"],
      ["volcengine_music", "/brand/providers/volcengine.svg"],
      ["volcengine_avatar", "/brand/providers/jimeng.svg"],
      ["volcengine_motion", "/brand/providers/jimeng.svg"],
      ["volcengine_speech", "/brand/providers/doubao.svg"],
      ["gemini", "/brand/providers/gemini.svg"],
      ["deepseek", "/brand/providers/deepseek.svg"],
      ["byteplus", "/brand/providers/byteplus.svg"],
    ];

    for (const [adapter, expectedSrc] of checks) {
      const { container } = render(<ProviderLogo adapterKey={adapter} />);
      const img = container.querySelector("img");
      expect(img).toBeTruthy();
      expect(img?.getAttribute("src")).toBe(expectedSrc);
    }
  });

  it("Anthropic 使用随主题变化的标识，兼容服务使用插头图标", () => {
    const { container, rerender } = render(
      <ProviderLogo adapterKey="anthropic" iconOnly />,
    );
    expect(container.querySelector("span")?.style.maskImage).toContain(
      "anthropic.svg",
    );
    rerender(<ProviderLogo adapterKey="compatible" iconOnly />);
    expect(container.querySelector(".lucide-plug")).toBeTruthy();
  });

  it("未知适配器正确回退到通用地球图标", () => {
    const { container } = render(
      <ProviderLogo adapterKey="unknown_provider" />,
    );
    expect(container.querySelector("svg")).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
  });
});

describe("providerLabel", () => {
  it("为所有支持的服务返回规范中文或品牌名称", () => {
    expect(providerLabel("openai")).toBe("OpenAI");
    expect(providerLabel("volcengine_ark")).toBe("火山方舟");
    expect(providerLabel("volcengine_music")).toBe("火山音乐");
    expect(providerLabel("volcengine_avatar")).toBe("即梦数字人");
    expect(providerLabel("volcengine_motion")).toBe("即梦动作模仿");
    expect(providerLabel("volcengine_speech")).toBe("豆包语音");
    expect(providerLabel("deepseek")).toBe("DeepSeek");
    expect(providerLabel("openrouter")).toBe("OpenRouter");
    expect(providerLabel("byteplus")).toBe("BytePlus");
    expect(providerLabel("vercel")).toBe("Vercel");
    expect(providerLabel("unknown")).toBe("其他服务");
  });
});
