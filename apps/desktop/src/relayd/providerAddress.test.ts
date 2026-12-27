import { expect, it } from "vitest";
import { validProviderUrl } from "./providerPresets.js";

it.each(["https://", "http:///", "https://#","https:///foo", "file:///test", "http://host:999999"])(
  "rejects incomplete endpoint %s", raw => expect(validProviderUrl(raw)).toBe(false),
);
it.each(["https://example.org/v1#", "http://localhost:11434", "http://[::1]:9000"])(
  "preserves supported endpoint %s", raw => expect(validProviderUrl(raw)).toBe(true),
);
