import SpotlightCard from "./SpotlightCard";

export default function CardLight() {
  return (
    <SpotlightCard
      aria-hidden
      spotlightColor="var(--foreground)"
      proximity={1}
      spotlightSize={175}
      intensity={0.12}
      borderGlow={0.42}
      smoothing={0.2}
    />
  );
}
