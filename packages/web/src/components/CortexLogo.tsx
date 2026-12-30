interface CortexLogoProps {
  className?: string;
}

export function CortexLogo({ className = 'h-5 w-5' }: CortexLogoProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      {/* Primary neural branches */}
      <path
        d="M12 12L12 4.5M12 12L18.5 8.25M12 12L18.5 15.75M12 12L12 19.5M12 12L5.5 15.75M12 12L5.5 8.25"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      {/* Subtle outer synaptic connections */}
      <path
        d="M12 4.5L18.5 8.25M18.5 15.75L12 19.5M12 19.5L5.5 15.75M5.5 8.25L12 4.5"
        stroke="currentColor"
        strokeOpacity="0.35"
        strokeWidth="1.15"
        strokeLinecap="round"
      />
      {/* Outer nodes */}
      <circle cx="12" cy="4.5" r="1.75" fill="currentColor" />
      <circle cx="18.5" cy="8.25" r="1.75" fill="currentColor" />
      <circle cx="18.5" cy="15.75" r="1.75" fill="currentColor" />
      <circle cx="12" cy="19.5" r="1.75" fill="currentColor" />
      <circle cx="5.5" cy="15.75" r="1.75" fill="currentColor" />
      <circle cx="5.5" cy="8.25" r="1.75" fill="currentColor" />
      {/* Core hub */}
      <circle cx="12" cy="12" r="2.75" fill="currentColor" />
    </svg>
  );
}
