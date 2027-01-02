import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

type PageHeadingProps = {
  icon: LucideIcon;
  eyebrow: string;
  title: ReactNode;
  description?: ReactNode;
  titleClassName?: string;
};

/** Consistent, decorative page identity tile for the five primary routes. */
export function PageHeading({ icon: Icon, eyebrow, title, description, titleClassName }: PageHeadingProps) {
  return (
    <div className="page-heading min-w-0">
      <span className="page-heading-icon glass-soft" aria-hidden="true">
        <Icon size={19} strokeWidth={1.8} />
      </span>
      <div className="min-w-0">
        <p className="eyebrow">{eyebrow}</p>
        <h1 className={titleClassName ?? "page-title mt-1 break-words"}>{title}</h1>
        {description && <p className="page-heading-description mt-2 max-w-2xl text-sm leading-6 muted">{description}</p>}
      </div>
    </div>
  );
}
