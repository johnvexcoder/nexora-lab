// The parts of ECharts that the charts here are made of. The whole library is
// more than twice the size.
import { use as register } from 'echarts/core';
import { BarChart, LineChart } from 'echarts/charts';
import { BrushComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';

register([LineChart, BarChart, GridComponent, TooltipComponent, BrushComponent, ToolboxComponent, MarkLineComponent, MarkAreaComponent, CanvasRenderer]);

export { init } from 'echarts/core';
