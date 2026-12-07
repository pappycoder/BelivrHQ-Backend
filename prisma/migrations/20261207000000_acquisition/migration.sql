CREATE TABLE public.church_acquisition (
 church_id TEXT PRIMARY KEY REFERENCES public.churches(id) ON DELETE CASCADE ON UPDATE CASCADE,
 referral_source TEXT, referral_other TEXT, campaign JSONB NOT NULL DEFAULT '{}',
 created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE public.acquisition_daily (
 day DATE NOT NULL, event TEXT NOT NULL, campaign_key TEXT NOT NULL,
 campaign JSONB NOT NULL, count INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(day,event,campaign_key)
);
ALTER TABLE public.church_acquisition ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.acquisition_daily ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.church_acquisition, public.acquisition_daily FROM anon, authenticated;
