import React, { useEffect, useState } from 'react';

interface RouteBarProps {
  route: string;
  onRouteApply: (route: string) => void;
  className?: string;
}

export const RouteBar: React.FC<RouteBarProps> = ({ route, onRouteApply, className }) => {
  const [routeInput, setRouteInput] = useState(route);

  useEffect(() => {
    setRouteInput(route);
  }, [route]);

  const submitRoute = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = routeInput.trim();
    const normalized = cleaned ? (cleaned.startsWith('/') ? cleaned : `/${cleaned}`) : '/';
    setRouteInput(normalized);
    onRouteApply(normalized);
  };

  return (
    <form onSubmit={submitRoute} className={`flex items-center gap-1.5 min-w-0 max-w-full shrink ${className || ''}`}>
      <span className="caps shrink-0">路由</span>
      <input
        type="text"
        value={routeInput}
        onChange={(e) => setRouteInput(e.target.value)}
        placeholder="/"
        title={routeInput}
        aria-label="同步路由路径"
        className="sheet-input bl-route-input w-44 sm:w-56 min-w-0 max-w-full h-7 text-xs mono"
      />
    </form>
  );
};
