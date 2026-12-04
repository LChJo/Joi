import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { JoiGoalCardDto, GoalInterjectionsPageDto } from '../shared/joi';
import { ApiError, type DigitalLifeApi } from './api';
import { currentLocale, t, useI18n } from './i18n';
import { submitComposerOnEnter } from './composer-keyboard';
import { randomUuid } from './random-uuid';
import './goal-interjections.css';

const statusKeys = {PENDING:'home.interjectPending',REVIEWING:'home.interjectReviewing',REVIEWED:'home.interjectReviewed',UNREVIEWED:'home.interjectUnreviewed'} as const;

export function GoalInterjectionDialog({api,goal,open,onClose,onChanged}:{api:DigitalLifeApi;goal:JoiGoalCardDto;open:boolean;onClose:()=>void;onChanged:()=>void}) {
  useI18n();
  const id=useId(), textarea=useRef<HTMLTextAreaElement>(null), sequence=useRef(0), sending=useRef(false);
  const submission=useRef<{key:string;text:string}|null>(null);
  const [draft,setDraft]=useState(''),[busy,setBusy]=useState(false),[loading,setLoading]=useState(false),[saved,setSaved]=useState(false);
  const [page,setPage]=useState<GoalInterjectionsPageDto>({items:[]}),[error,setError]=useState<string|null>(null);
  const [reload,setReload]=useState(0);
  useEffect(()=>{
    if(!open)return;
    const request=++sequence.current;
    let current=true;
    const valid=()=>current&&sequence.current===request;
    queueMicrotask(()=>{if(valid())setLoading(true);});
    void api.listGoalInterjections(goal.goalId).then(value=>{if(valid())setPage(value);})
      .catch(()=>{if(valid())setError(t('home.interjectLoadFailed'));})
      .finally(()=>{if(valid())setLoading(false);});
    return ()=>{current=false;};
  },[api,goal.goalId,goal.pendingInterjectionCount,goal.interjectionReviewing,open,reload]);
  useEffect(()=>{if(open)textarea.current?.focus();},[open]);
  const submit=()=>{
    const text=draft.trim();
    if(sending.current||goal.canInterject!==true||!text||text.length>8000)return;
    const identity=submission.current?.text===text?submission.current:{key:randomUuid(),text};
    submission.current=identity;sending.current=true;setBusy(true);setError(null);setSaved(false);sequence.current++;setLoading(false);
    void api.sendGoalInterjection(goal.goalId,text,identity.key).then(receipt=>{
      setPage(current=>({...current,items:[{...receipt,text},...current.items.filter(item=>item.interjectionId!==receipt.interjectionId)]}));
      submission.current=null;setDraft('');setSaved(true);onChanged();
    }).catch((reason:unknown)=>setError(reason instanceof ApiError?reason.displayMessage:t('home.interjectFailed')))
      .finally(()=>{sending.current=false;setBusy(false);textarea.current?.focus();});
  };
  const more=()=>{
    if(loading||page.nextCursor===undefined)return;
    const request=++sequence.current;setLoading(true);
    void api.listGoalInterjections(goal.goalId,page.nextCursor).then(value=>{
      if(sequence.current===request)setPage(current=>({...value,items:[...current.items,...value.items.filter(item=>!current.items.some(old=>old.interjectionId===item.interjectionId))]}));
    }).catch(()=>{if(sequence.current===request)setError(t('home.interjectLoadFailed'));}).finally(()=>{if(sequence.current===request)setLoading(false);});
  };
  if(!open)return null;
  const canSend=goal.canInterject===true;
  return createPortal(<div className="dialog-backdrop" onClick={event=>{event.stopPropagation();if(event.target===event.currentTarget&&!busy)onClose();}}>
    <section className="dialog joi-interjection-dialog" role="dialog" aria-modal="true" aria-labelledby={id} onKeyDown={event=>{if(event.key==='Escape'&&!busy){event.stopPropagation();onClose();}}}>
      <h2 id={id}>{t('home.interject')}</h2><strong className="joi-interjection-title">{goal.title}</strong>
      {canSend?<><p>{t('home.interjectHint')}</p><textarea ref={textarea} aria-label={t('home.interjectInput')} placeholder={t('home.interjectInput')} rows={3} maxLength={8000} disabled={busy} value={draft} onChange={event=>{setDraft(event.target.value);setSaved(false);}} onKeyDown={event=>submitComposerOnEnter(event,submit)} />
        <div className="joi-interjection-actions"><button type="button" className="button primary" disabled={busy||!draft.trim()} onClick={submit}>{t('home.interjectSubmit')}</button></div></>:null}
      {saved?<span role="status" className="field-hint">{t('home.interjectSaved')}</span>:null}
      {error?<p role="alert" className="inline-notice danger">{error} <button type="button" className="button ghost" onClick={()=>{setError(null);setReload(value=>value+1);}}>{t('common.retry')}</button></p>:null}
      {page.items.length>0?<div className="joi-interjection-history"><h3>{t('home.interjectHistory')}</h3><ul>{page.items.map(item=><li key={item.interjectionId}><div><time>{new Date(item.acceptedAt).toLocaleString(currentLocale())}</time><span>{t(statusKeys[item.status])}</span></div><p>{item.text}</p></li>)}</ul></div>:null}
      {page.nextCursor!==undefined?<button type="button" className="button ghost" disabled={loading} onClick={more}>{t('home.loadMoreResults')}</button>:null}
      <button type="button" className="button quiet" onClick={onClose} disabled={busy}>{t('common.close')}</button>
    </section>
  </div>,document.body);
}
