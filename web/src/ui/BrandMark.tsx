import React from 'react';

export const BRAND_LOGO_TRUNK_PATH = 'M7 57V24L24 7H38V21L21 38V57H7Z';
export const BRAND_LOGO_BRANCH_PATH = 'M26 48V38L57 7V31L40 48H26Z';

export interface BrandMarkProps {
  size?: number;
  className?: string;
  trunkFill?: string;
  branchFill?: string;
  testId?: string;
}

export const BrandMark: React.FC<BrandMarkProps> = ({
  size = 20,
  className,
  trunkFill = 'var(--bl-logo-trunk, #121722)',
  branchFill = 'var(--bl-logo-branch, #0071E3)',
  testId = 'brand-mark',
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 64 64"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
    data-testid={testId}
    className={className ? `shrink-0 ${className}` : 'shrink-0'}
  >
    <path d={BRAND_LOGO_TRUNK_PATH} fill={trunkFill} />
    <path d={BRAND_LOGO_BRANCH_PATH} fill={branchFill} />
  </svg>
);
