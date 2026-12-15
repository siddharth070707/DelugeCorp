import {
  Bar,
  BarChart,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

const TOOLTIP_STYLE = {
  background: "#0d1117",
  border: "1px solid #30363d",
  borderRadius: 8,
  fontSize: 12,
};

export function RecentRainfallChart({ history }) {
  if (!history || history.length === 0) {
    return <p className="small">Historical 14-day rainfall data unavailable.</p>;
  }
  return (
    <ResponsiveContainer width="100%" height={205}>
      <BarChart data={history}>
        <XAxis dataKey="label" stroke="#8b949e" fontSize={11} minTickGap={16} />
        <YAxis stroke="#8b949e" fontSize={11} unit=" mm" width={54} />
        <Tooltip contentStyle={TOOLTIP_STYLE} />
        <Legend wrapperStyle={{ fontSize: 11 }} />
        <Bar dataKey="precipitation" name="Precipitation (mm)" fill="#58a6ff" radius={[3, 3, 0, 0]} />
        <Bar dataKey="rain" name="Liquid rain (mm)" fill="#22d3ee" radius={[3, 3, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}

export function ForecastWeatherChart({ forecast }) {
  if (!forecast || forecast.length === 0) {
    return <p className="small">Upcoming 7-day weather forecast unavailable.</p>;
  }
  return (
    <ResponsiveContainer width="100%" height={205}>
      <ComposedChart data={forecast}>
        <XAxis dataKey="label" stroke="#8b949e" fontSize={11} />
        <YAxis yAxisId="rain" stroke="#8b949e" fontSize={11} unit=" mm" width={54} />
        <YAxis yAxisId="temp" orientation="right" stroke="#8b949e" fontSize={11} unit="°C" width={46} />
        <Tooltip contentStyle={TOOLTIP_STYLE} />
        <Legend wrapperStyle={{ fontSize: 11 }} />
        <Bar yAxisId="rain" dataKey="precipitation" name="Forecast precip (mm)" fill="#3fb950" radius={[3, 3, 0, 0]} />
        <Line yAxisId="temp" dataKey="tempMax" name="Max temp (°C)" stroke="#e8b73a" strokeWidth={2} dot={{ r: 3 }} />
        <Line yAxisId="temp" dataKey="tempMin" name="Min temp (°C)" stroke="#8b949e" strokeDasharray="4 4" dot={false} />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

export function RiverDischargeChart({ flood }) {
  if (!flood) {
    return <p className="small">River discharge telemetry unavailable.</p>;
  }
  if (flood.coverage === "unsupported") {
    return (
      <div className="env-empty-box">
        <strong>No GloFAS River Network Coverage</strong>
        <p className="small">{flood.coverageNote}</p>
      </div>
    );
  }
  return (
    <ResponsiveContainer width="100%" height={225}>
      <LineChart data={flood.series}>
        <XAxis dataKey="label" stroke="#8b949e" fontSize={11} minTickGap={20} />
        <YAxis stroke="#8b949e" fontSize={11} unit=" m³/s" width={68} domain={["auto", "auto"]} />
        <Tooltip contentStyle={TOOLTIP_STYLE} />
        <Legend wrapperStyle={{ fontSize: 11 }} />
        <ReferenceLine
          x={flood.todayUtc.slice(5)}
          stroke="#8b949e"
          strokeDasharray="3 3"
          label={{ value: "Today", fill: "#8b949e", fontSize: 10, position: "insideTopRight" }}
        />
        <Line
          dataKey="historical"
          name="Past GloFAS estimate (m³/s)"
          stroke="#58a6ff"
          strokeWidth={2}
          dot={false}
          connectNulls={false}
        />
        <Line
          dataKey="forecast"
          name="Forecast GloFAS (m³/s)"
          stroke="#e8b73a"
          strokeWidth={2}
          strokeDasharray="5 4"
          dot={{ r: 2 }}
          connectNulls={false}
        />
        <Line
          dataKey="forecastMax"
          name="Ensemble max (m³/s)"
          stroke="#e5484d"
          strokeWidth={1.2}
          strokeDasharray="2 3"
          dot={false}
          connectNulls={false}
        />
      </LineChart>
    </ResponsiveContainer>
  );
}
