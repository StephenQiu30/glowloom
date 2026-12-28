"use client";
import BlurText from "./BlurText";

export default function RevealTitle({ text }: { text: string }) {
  return (
    <BlurText
      key={text}
      text={text}
      trigger="load"
      animateBy="letters"
      delay={32}
      direction="bottom"
      distance={14}
      blur={5}
      stepDuration={0.19}
    />
  );
}
