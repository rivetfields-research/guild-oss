import { describe, expect, it } from "vitest";
import { prepareMarkdownMedia } from "./chat-message-media-markdown.ts";
import type { ProjectedMessageContent } from "./chat-message-media.ts";

const image = (url: string) =>
  ({ type: "image", image: { url } }) as unknown as Extract<ProjectedMessageContent, { type: "image" }>;

describe("prepareMarkdownMedia", () => {
  it("puts back-to-back images in one gallery slot", () => {
    const { markdown, media } = prepareMarkdownMedia(
      [
        { type: "text", text: "Six slides ready." },
        image("1.png"),
        { type: "text", text: "\n" },
        image("2.png"),
        image("3.png"),
        { type: "text", text: "Caption below." },
        image("4.png"),
      ],
      () => null,
    );
    expect(media.items).toHaveLength(2);
    const [gallery, single] = media.items as Array<{ image: { url: string }; images?: { url: string }[] }>;
    expect(gallery.images?.map((i) => i.url)).toEqual(["1.png", "2.png", "3.png"]);
    expect(single.images).toBeUndefined();
    expect(single.image.url).toBe("4.png");
    expect(markdown.match(new RegExp(`${media.prefix}\\d+END`, "g"))).toEqual([
      `${media.prefix}0END`,
      `${media.prefix}1END`,
    ]);
  });

  it("keeps an image apart from a non-image attachment that follows it", () => {
    const { media } = prepareMarkdownMedia(
      [image("1.png"), { type: "attachment", attachment: { name: "plan.json" } } as never, image("2.png")],
      () => null,
    );
    expect(media.items).toHaveLength(3);
  });
});
