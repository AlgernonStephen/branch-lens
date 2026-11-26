import React, { useEffect, useState } from 'react';

interface RouteBarProps {
  route: string;
  onRouteApply: (route: string) => void;
}

export const RouteBar: React.FC<RouteBarProps> = ({ route, onRouteApply }) => {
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
    <form onSubmit={submitRoute} className="hidden xl:flex items-center gap-1.5 mr-1">
      <span className="caps">路由</span>
      <input
        type="text"
        value={routeInput}
        onChange={(e) => setRouteInput(e.target.value)}
        placeholder="/"
        aria-label="同步路由路径"
        className="sheet-input w-28 h-8 text-xs mono"
      />
    </form>
  );
};
