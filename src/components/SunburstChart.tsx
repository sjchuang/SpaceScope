import React, { useRef, useEffect } from 'react'
import * as d3 from 'd3'

interface DataNode {
    name: string
    size: number
    path?: string
    value?: number // Added by d3 hierarchy
    children?: DataNode[]
}

interface SunburstChartProps {
    data: DataNode
    width?: number
    height?: number
    importanceMap?: Map<string, number>
    onHover?: (node: DataNode | null) => void
    onClick?: (node: DataNode) => void
}

export const SunburstChart: React.FC<SunburstChartProps> = ({
    data,
    width = 600,
    height = 600,
    importanceMap,
    onHover,
    onClick
}) => {
    const svgRef = useRef<SVGSVGElement>(null)
    const gRef = useRef<SVGGElement>(null)

    const widthNum = width || 800
    const heightNum = height || 800

    useEffect(() => {
        if (!data || !svgRef.current) return

        // Use client size if available for better centering logic
        const container = svgRef.current.parentElement
        const clientWidth = container?.clientWidth || widthNum
        const clientHeight = container?.clientHeight || heightNum

        const radius = Math.min(clientWidth, clientHeight) / 2

        // Select logic
        const svg = d3.select(svgRef.current)
            .attr("viewBox", `0 0 ${clientWidth} ${clientHeight}`)

        // Zoom logic
        const zoom = d3.zoom<SVGSVGElement, unknown>()
            .scaleExtent([0.5, 8]) // Zoom limits
            .on("zoom", (event) => {
                if (gRef.current) {
                    d3.select(gRef.current).attr("transform", event.transform)
                }
            })

        svg.call(zoom)

        // Initial transform
        svg.call(zoom.transform, d3.zoomIdentity.translate(clientWidth / 2, clientHeight / 2))


        const g = d3.select(gRef.current)
        g.selectAll("*").remove() // Clear previous

        const partition = d3.partition<DataNode>()
            .size([2 * Math.PI, radius])

        const root = d3.hierarchy<DataNode>(data)
            .sum((d: DataNode) => d.size)
            .sort((a, b) => (b.value || 0) - (a.value || 0))

        partition(root)

        const arc = d3.arc<d3.HierarchyRectangularNode<DataNode>>()
            .startAngle(d => d.x0)
            .endAngle(d => d.x1)
            .padAngle(d => Math.min((d.x1 - d.x0) / 2, 0.005))
            .padRadius(radius / 2)
            .innerRadius(d => d.y0)
            .outerRadius(d => d.y1 - 1)

        // Color scale
        const color = d3.scaleOrdinal(d3.quantize(d3.interpolateRainbow, data.children ? data.children.length + 1 : 1))

        // Filter small items (less than 1% of total) for visibility
        const totalSize = root.value || 0
        const threshold = totalSize * 0.005 // 0.5%

        g.selectAll("path")
            .data(root.descendants().filter(d => d.depth && (d.value || 0) > threshold) as d3.HierarchyRectangularNode<DataNode>[])
            .join("path")
            .attr("fill", (d) => {
                let currentNode: d3.HierarchyRectangularNode<DataNode> | null = d;
                while (currentNode && currentNode.depth > 1 && currentNode.parent) {
                    currentNode = currentNode.parent;
                }
                return currentNode ? color(currentNode.data.name) : '#ccc';
            })
            .attr("fill-opacity", (d: any) => {
                // Use importance-based opacity if available
                if (importanceMap && d.data.path) {
                    const importance = importanceMap.get(d.data.path)
                    if (importance !== undefined) {
                        // Map 0-100 to 0.15-0.9 (lower importance = more faded)
                        return 0.15 + (importance / 100) * 0.75
                    }
                }
                return 0.6 // Default opacity
            })
            .attr("d", arc)
            .style("cursor", "pointer")
            .on("mouseenter", (event: any, d: any) => {
                d3.select(event.currentTarget).attr("fill-opacity", 1)
                if (onHover) onHover(d.data)
            })
            .on("mouseleave", (event: any, d: any) => {
                // Restore importance-based opacity or default
                let opacity = 0.6
                if (importanceMap && d.data.path) {
                    const importance = importanceMap.get(d.data.path)
                    if (importance !== undefined) {
                        opacity = 0.15 + (importance / 100) * 0.75
                    }
                }
                d3.select(event.currentTarget).attr("fill-opacity", opacity)
                if (onHover) onHover(null)
            })
            .on("click", (_event: any, d: any) => {
                if (onClick) onClick(d.data)
            })
            .append("title")
            .text((d: any) => `${d.ancestors().map((n: any) => n.data.name).reverse().join("/")}\n${d.value}`)

    }, [data, width, height, importanceMap])

    return (
        <svg
            ref={svgRef}
            width={width || "100%"}
            height={height || "100%"}
            className="overflow-visible cursor-move block"
        >
            <rect width="100%" height="100%" fill="transparent" />
            <g ref={gRef}></g>
        </svg>
    )
}
