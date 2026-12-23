type CompanyLogoVariant = "light" | "dark" | "symbol";

const logoSources: Record<CompanyLogoVariant, string> = {
  light: "/assets/branding/03-horizontal-logo.svg",
  dark: "/assets/branding/14-website-header-horizontal-light.svg",
  symbol: "/assets/branding/02-standalone-logo-symbol.svg",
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
