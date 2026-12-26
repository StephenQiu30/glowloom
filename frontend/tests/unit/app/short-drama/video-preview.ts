import { cleanup, screen, fireEvent } from "@testing-library/react";
import { jest } from "@jest/globals";
export function videoMetadata(duration: number) {
  const element = screen.getByLabelText("预览源视频");
  Object.defineProperty(element, "duration", {
    configurable: true,
    value: duration,
  });
  fireEvent.loadedMetadata(element);
}
export function mockPreview() {
  const create = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
  const revoke = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: jest.fn(() => "blob:preview"),
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: jest.fn(),
  });
  return () => {
    cleanup();
    if (create) Object.defineProperty(URL, "createObjectURL", create);
    else Reflect.deleteProperty(URL, "createObjectURL");
    if (revoke) Object.defineProperty(URL, "revokeObjectURL", revoke);
    else Reflect.deleteProperty(URL, "revokeObjectURL");
  };
}
