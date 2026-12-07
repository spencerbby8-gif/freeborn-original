"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { CheckIcon } from "@/components/icons";

type Props={label:string;options:readonly string[];value:string[];onChange?:(value:string[])=>void;error?:string;hint?:string;optional?:boolean;min?:number;max?:number;collapseAfter?:number};
export function ChipSelect({label,options,value,onChange,error,hint,optional,min,max,collapseAfter}:Props){
 const [expanded,setExpanded]=useState(false);const collapsible=Boolean(collapseAfter&&options.length>collapseAfter);const visible=collapsible&&!expanded?options.filter((o,i)=>i<(collapseAfter??0)||value.includes(o)):options;
 /* A6: the minimum is stated LIVE — an emphasised counter and a rule line
    under the chips — so the rule never first appears only after Continue. */
 const belowMin=min!==undefined&&value.length<min;
 return <fieldset className="setup-chip-group"><legend className="setup-label">{label}<span style={belowMin?{color:"var(--color-danger)"}:undefined}>{max?`${value.length}/${max}`:optional?"Optional":""}</span></legend><div className="setup-chips">{visible.map(o=>{const selected=value.includes(o);return <Button unstyled key={o} type="button" className={`setup-chip ${selected?"selected":""}`} aria-pressed={selected} disabled={!selected&&Boolean(max&&value.length>=max)} onClick={()=>onChange?.(selected?value.filter(v=>v!==o):[...value,o])}>{selected&&<CheckIcon size={13}/>} {o}</Button>;})}</div>{collapsible&&<Button unstyled type="button" className="setup-disclosure" aria-expanded={expanded} onClick={()=>setExpanded(v=>!v)}>{expanded?"Show less":`Show all ${options.length}`}</Button>}{belowMin&&<p className="setup-field-hint" role="status">Pick at least {min} {label.toLowerCase()} — {min-value.length} more to go.</p>}{(hint||error)&&<p className={error?"setup-field-error":"setup-field-hint"} role={error?"alert":undefined}>{error||hint}</p>}</fieldset>;
}
