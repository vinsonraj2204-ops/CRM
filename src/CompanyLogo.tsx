type CompanyLogoVariant = "light" | "dark" | "symbol";

const logoSources: Record<CompanyLogoVariant, string> = {
  light: "/assets/branding/wordmark-only-2600px.png",
  dark: "/assets/branding/website-header-logo-2600px.png",
  symbol: "/assets/branding/standalone-logo-symbol-2048px.png",
};

export function CompanyLogo({
  variant,
  alt = "ShinecoreX",
  className = "",
}: {
  variant: CompanyLogoVariant;
  alt?: string;
  className?: string;
}) {
  return (
    <img
      className={`company-logo ${className}`.trim()}
      src={logoSources[variant]}
      alt={alt}
      decoding="async"
    />
  );
}
